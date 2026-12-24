/*
  Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 
  Licensed under the Apache License, Version 2.0 (the "License").
  You may not use this file except in compliance with the License.
  You may obtain a copy of the License at
 
  http://www.apache.org/licenses/LICENSE-2.0
 
  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
*/

import { AbstractConnectionPlugin } from "../../abstract_connection_plugin";
import { PluginService } from "../../plugin_service";
import { ClientUtils } from "../../utils/client_utils";
import { RdsUtils } from "../../utils/rds_utils";
import { SubscribedMethodHelper } from "../../utils/subscribed_method_helper";
import { FailoverMode, failoverModeFromValue } from "../failover/failover_mode";
import { StaleDnsHelper } from "../stale_dns/stale_dns_helper";
import { TelemetryCounter } from "../../utils/telemetry/telemetry_counter";
import { HostInfo } from "../../host_info";
import { HostListProviderService } from "../../host_list_provider_service";
import { WrapperProperties } from "../../wrapper_property";
import { RdsUrlType } from "../../utils/rds_url_type";
import { logger } from "../../../logutils";
import { Messages } from "../../utils/messages";
import {
  AwsWrapperError,
  FailoverFailedError,
  FailoverSuccessError,
  InternalQueryTimeoutError,
  TransactionResolutionUnknownError,
  UnavailableHostError
} from "../../utils/errors";
import { ClientWrapper } from "../../client_wrapper";
import { HostAvailability } from "../../host_availability/host_availability";
import { TelemetryTraceLevel } from "../../utils/telemetry/telemetry_trace_level";
import { HostRole } from "../../host_role";
import { ReaderFailoverResult } from "../failover/reader_failover_result";
import { logTopology, sleep } from "../../utils/utils";
import { FullServicesContainer } from "../../utils/full_services_container";

export class Failover2Plugin extends AbstractConnectionPlugin {
  private static readonly TELEMETRY_WRITER_FAILOVER = "failover to writer instance";
  private static readonly TELEMETRY_READER_FAILOVER = "failover to reader";
  private static readonly METHOD_END = "end";
  private static readonly READER_FAILOVER_RETRY_INTERVAL_MS = 100;
  private static readonly SUBSCRIBED_METHODS: Set<string> = new Set(["initHostProvider", ...SubscribedMethodHelper.NETWORK_BOUND_METHODS]);
  private readonly _staleDnsHelper: StaleDnsHelper;
  protected readonly properties: Map<string, any>;
  private readonly servicesContainer: FullServicesContainer;
  protected readonly pluginService: PluginService;
  protected readonly rdsHelper: RdsUtils;
  protected readonly failoverWriterTriggeredCounter: TelemetryCounter;
  protected readonly failoverWriterSuccessCounter: TelemetryCounter;
  protected readonly failoverWriterFailedCounter: TelemetryCounter;
  protected readonly failoverReaderTriggeredCounter: TelemetryCounter;
  protected readonly failoverReaderSuccessCounter: TelemetryCounter;
  protected readonly failoverReaderFailedCounter: TelemetryCounter;
  protected telemetryFailoverAdditionalTopTraceSetting: boolean = false;
  protected rdsUrlType: RdsUrlType | null = null;
  protected _isInTransaction: boolean = false;
  private _lastError: any;
  failoverMode: FailoverMode = FailoverMode.UNKNOWN;

  protected hostListProviderService?: HostListProviderService;
  protected enableFailoverSetting: boolean = WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.defaultValue;
  protected readonly failoverTimeoutSettingMs: number = WrapperProperties.FAILOVER_TIMEOUT_MS.defaultValue;
  protected readonly failoverReaderHostSelectorStrategy: string = WrapperProperties.FAILOVER_READER_HOST_SELECTOR_STRATEGY.defaultValue;

  constructor(servicesContainer: FullServicesContainer, properties: Map<string, any>, rdsHelper: RdsUtils) {
    super();
    this.properties = properties;
    this.servicesContainer = servicesContainer;
    this.pluginService = servicesContainer.pluginService;
    this.rdsHelper = rdsHelper;
    this._staleDnsHelper = new StaleDnsHelper(this.pluginService);
    this.enableFailoverSetting = WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.get(this.properties);
    this.failoverTimeoutSettingMs = WrapperProperties.FAILOVER_TIMEOUT_MS.get(this.properties);
    this.failoverReaderHostSelectorStrategy = WrapperProperties.FAILOVER_READER_HOST_SELECTOR_STRATEGY.get(this.properties);

    const telemetryFactory = this.pluginService.getTelemetryFactory();
    this.failoverWriterTriggeredCounter = telemetryFactory.createCounter("writerFailover.triggered.count");
    this.failoverWriterSuccessCounter = telemetryFactory.createCounter("writerFailover.completed.success.count");
    this.failoverWriterFailedCounter = telemetryFactory.createCounter("writerFailover.completed.failed.count");
    this.failoverReaderTriggeredCounter = telemetryFactory.createCounter("readerFailover.triggered.count");
    this.failoverReaderSuccessCounter = telemetryFactory.createCounter("readerFailover.completed.success.count");
    this.failoverReaderFailedCounter = telemetryFactory.createCounter("readerFailover.completed.failed.count");
  }

  override getSubscribedMethods(): Set<string> {
    return Failover2Plugin.SUBSCRIBED_METHODS;
  }

  override initHostProvider(
    hostInfo: HostInfo,
    props: Map<string, any>,
    hostListProviderService: HostListProviderService,
    initHostProviderFunc: () => void
  ): void {
    this.hostListProviderService = hostListProviderService;
    if (!this.enableFailoverSetting) {
      return;
    }

    initHostProviderFunc();
  }

  protected isFailoverEnabled(): boolean {
    return (
      this.enableFailoverSetting &&
      this.rdsUrlType !== RdsUrlType.RDS_PROXY &&
      this.rdsUrlType !== RdsUrlType.RDS_PROXY_ENDPOINT &&
      this.pluginService.getAllHosts() &&
      this.pluginService.getAllHosts().length > 0
    );
  }

  override async connect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    this.initFailoverMode();

    if (
      // Failover is not enabled, does not require additional processing.
      !this.enableFailoverSetting ||
      !WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.get(props)
    ) {
      return await this._staleDnsHelper.getVerifiedConnection(hostInfo.host, isInitialConnection, this.hostListProviderService!, props, connectFunc);
    }

    const hostInfoWithAvailability: HostInfo = this.pluginService.getHosts().find((x) => x.hostAndPort === hostInfo.hostAndPort);

    let client: ClientWrapper = null;
    if (!hostInfoWithAvailability || hostInfoWithAvailability.getAvailability() != HostAvailability.NOT_AVAILABLE) {
      try {
        client = await this._staleDnsHelper.getVerifiedConnection(
          hostInfo.host,
          isInitialConnection,
          this.hostListProviderService!,
          props,
          connectFunc
        );
      } catch (error) {
        if (!this.shouldErrorTriggerClientSwitch(error)) {
          throw error;
        }

        this.pluginService.setAvailability(hostInfo, HostAvailability.NOT_AVAILABLE);

        try {
          // Unable to directly connect, attempt failover.
          await this.failover();
        } catch (error) {
          if (error instanceof FailoverSuccessError) {
            client = this.pluginService.getCurrentClient().targetClient;
          } else {
            throw error;
          }
        }
      }
    } else {
      try {
        // Host is unavailable or not part of the topology. Try to refresh host list and failover.
        await this.pluginService.refreshHostList();
        await this.failover();
      } catch (error) {
        if (error instanceof FailoverSuccessError) {
          client = this.pluginService.getCurrentClient().targetClient;
        } else {
          throw error;
        }
      }
    }

    if (!client) {
      // This should be unreachable, the above logic will either get a connection successfully or throw an error.
      throw new AwsWrapperError(Messages.get("Failover2.unableToConnect"));
    }

    if (isInitialConnection) {
      await this.pluginService.refreshHostList();
    }

    return client;
  }

  override async execute<T>(methodName: string, methodFunc: () => Promise<T>): Promise<T> {
    // Verify there weren't any unexpected errors emitted while the connection was idle.
    if (this.pluginService.hasNetworkError()) {
      // Throw the unexpected error directly to be handled.
      throw this.pluginService.getUnexpectedError();
    }

    if (!this.enableFailoverSetting || this.canDirectExecute(methodName)) {
      return await methodFunc();
    }

    let result: T = null;
    try {
      result = await methodFunc();
    } catch (error) {
      logger.debug(Messages.get("Failover.detectedError", error.message));
      if (this._lastError !== error && this.shouldErrorTriggerClientSwitch(error)) {
        await this.invalidateCurrentClient();
        const currentHostInfo: HostInfo = this.pluginService.getCurrentHostInfo();
        if (currentHostInfo !== null) {
          this.pluginService.setAvailability(currentHostInfo, HostAvailability.NOT_AVAILABLE);
        }
        await this.failover();
        this._lastError = error;
      }
      throw error;
    }
    return result;
  }

  async failover() {
    if (this.failoverMode === FailoverMode.STRICT_WRITER) {
      await this.failoverWriter();
    } else {
      await this.failoverReader();
    }

    this.throwFailoverSuccessException();
  }

  protected throwFailoverSuccessException(): void {
    if (this._isInTransaction || this.pluginService.isInTransaction()) {
      // "Transaction resolution unknown. Please re-configure session state if required and try
      // restarting transaction."
      logger.debug(Messages.get("Failover.transactionResolutionUnknownError"));
      throw new TransactionResolutionUnknownError(Messages.get("Failover.transactionResolutionUnknownError"));
    } else {
      // "The active SQL connection has changed due to a connection failure. Please re-configure
      // session state if required."
      throw new FailoverSuccessError();
    }
  }

  private async failoverReader() {
    const telemetryFactory = this.pluginService.getTelemetryFactory();
    const telemetryContext = telemetryFactory.openTelemetryContext(Failover2Plugin.TELEMETRY_READER_FAILOVER, TelemetryTraceLevel.NESTED);
    this.failoverReaderTriggeredCounter.inc();

    const failoverEndTimeMs = Date.now() + this.failoverTimeoutSettingMs;

    try {
      logger.debug(Messages.get("Failover.startReaderFailover"));
      await telemetryContext.start(async () => {
        if (!(await this.pluginService.forceMonitoringRefresh(false, 0))) {
          // Unable to establish SQL connection to an instance.
          this.failoverReaderFailedCounter.inc();
          logger.error(Messages.get("Failover2.unableToFetchTopology"));
          throw new FailoverFailedError(Messages.get("Failover2.unableToFetchTopology"));
        }
        try {
          const result: ReaderFailoverResult = await this.getReaderFailoverConnection(failoverEndTimeMs);
          logger.info(Messages.get("Failover.establishedConnection", result.newHost.host));
          this.failoverReaderSuccessCounter.inc();
          await this.pluginService.abortCurrentClient();
          await this.pluginService.setCurrentClient(result.client, result.newHost);
          await this.pluginService.forceRefreshHostList();
        } catch (error) {
          this.failoverReaderFailedCounter.inc();
          logger.error(Messages.get("Failover.unableToConnectToReader"));
          throw new FailoverFailedError(Messages.get("Failover.unableToConnectToReader"));
        }
      });
    } finally {
      if (this.telemetryFailoverAdditionalTopTraceSetting) {
        await telemetryFactory.postCopy(telemetryContext, TelemetryTraceLevel.FORCE_TOP_LEVEL);
      }
    }
  }

  /**
   * Removes a host from a candidate list, matching on `hostAndPort` rather than object identity.
   *
   * A host selector may hand back a host object that is equal to, but not the same object as, the one held in the
   * list, so `indexOf` yields -1 and `splice(-1, 1)` would remove the last element: an untried candidate rather than
   * the one that failed. The guarded index makes a host that is absent a no-op instead.
   */
  private removeHost(hosts: HostInfo[], host: HostInfo): void {
    const index = hosts.findIndex((x) => x.hostAndPort === host.hostAndPort);
    if (index !== -1) {
      hosts.splice(index, 1);
    }
  }

  /**
   * Opens a connection to a reader, retrying in rounds until `failoverEndTimeMs`.
   *
   * The host list is read once per round rather than once per failover, because the roles in it may not be accurate
   * until the new topology becomes available: a candidate that could not be used in one round may have been rebuilt,
   * promoted or demoted by the next. The writer is latched on first discovery, since the host this failover started
   * from is the one worth retrying once the readers are exhausted, and latching it keeps a writer that is demoted
   * mid-failover from being mistaken for a fresh one.
   *
   * Each candidate is recorded and taken off the round's list before it is attempted, and a candidate named twice in
   * one round ends that round. This guarantees the inner loop makes progress: a selector is free to ignore the list
   * it is given and answer from its own cache, so without the record it could keep naming one host until the failover
   * budget ran out, leaving the rest of the list untried. Recording the attempt rather than requiring the host to be
   * on the list still gives such a selector its one attempt per round.
   *
   * Every candidate connection is held in a binding the `finally` can reach, and is cleared only when it is handed to
   * the caller or closed. A connection opened here and then rejected by the role query has no other owner, so without
   * that the socket and its server-side session leak until the server's idle timeout, once per attempt. For the same
   * reason the role is recorded before the connection is closed, so that a failure to close still keeps what the
   * attempt learned.
   */
  private async getReaderFailoverConnection(failoverEndTimeMs: number): Promise<ReaderFailoverResult> {
    let originalWriter: HostInfo | undefined;
    let isOriginalWriterStillWriter: boolean = false;
    let needDelay: boolean = false;

    while (Date.now() < failoverEndTimeMs) {
      if (needDelay) {
        // Every candidate failed in the previous round. Without a wait, a round whose attempts fail without any I/O
        // keeps the event loop busy until the failover times out.
        await sleep(Math.min(Failover2Plugin.READER_FAILOVER_RETRY_INTERVAL_MS, Math.max(failoverEndTimeMs - Date.now(), 0)));
      }
      needDelay = true;

      // The roles in the host list may not be accurate, depending on whether the new topology has become available yet.
      const hosts = this.pluginService.getHosts();
      const readerCandidates = hosts.filter((x) => x.role === HostRole.READER);
      if (!originalWriter) {
        originalWriter = hosts.find((x) => x.role === HostRole.WRITER);
        isOriginalWriterStillWriter = false;
      }

      // Try all the original readers. Copy the list, so that the readers that fail in this round are tried again in the next one.
      const remainingReaders = [...readerCandidates];
      const attempted = new Set<string>();
      while (remainingReaders.length > 0 && Date.now() < failoverEndTimeMs) {
        let readerCandidate: HostInfo | undefined;
        try {
          readerCandidate = this.pluginService.getHostInfoByStrategy(HostRole.READER, this.failoverReaderHostSelectorStrategy, remainingReaders);
        } catch (error) {
          logger.info(Messages.get("Failover2.errorSelectingReaderHost", error.message));
        }

        if (!readerCandidate) {
          // No reader can be selected in this round, move on to the original writer.
          logger.info(Messages.get("Failover2.readerCandidateNull"));
          break;
        } else {
          if (attempted.has(readerCandidate.hostAndPort)) {
            logger.info(Messages.get("Failover2.readerCandidateAlreadyTried", readerCandidate.hostAndPort));
            break;
          }
          attempted.add(readerCandidate.hostAndPort);
          this.removeHost(remainingReaders, readerCandidate);

          let candidateClient: ClientWrapper | null = null;
          try {
            candidateClient = await this.createConnectionForHost(readerCandidate);
            const role: HostRole = await this.pluginService.getHostRole(candidateClient);
            if (role === HostRole.READER || this.failoverMode !== FailoverMode.STRICT_READER) {
              if (role !== readerCandidate.role) {
                // Update readerCandidate to reflect correct role.
                readerCandidate = this.pluginService.getHostInfoBuilder().copyFrom(readerCandidate).withRole(role).build();
              }
              const result = new ReaderFailoverResult(candidateClient, readerCandidate, true);
              candidateClient = null;
              return result;
            }

            if (role === HostRole.WRITER) {
              // The readerCandidate is a writer, remove it from the list of reader candidates.
              this.removeHost(readerCandidates, readerCandidate);
            } else {
              logger.info(Messages.get("Failover2.strictReaderUnknownHostRole"));
            }

            await candidateClient.end();
            candidateClient = null;
          } catch {
            // Unable to connect to readerCandidate.
          } finally {
            if (candidateClient) {
              await this.pluginService.abortTargetClient(candidateClient);
            }
          }
        }
      }

      // No reader connection succeeded, try to connect to original writer.
      if (!originalWriter || Date.now() > failoverEndTimeMs) {
        // No writer found in topology, or we have timed out.
        continue;
      }

      if (this.failoverMode === FailoverMode.STRICT_READER && isOriginalWriterStillWriter) {
        // Original writer has been verified, and it is not valid in strict-reader mode.
        continue;
      }

      // Try the original writer, which may have been demoted.
      let candidateClient: ClientWrapper | null = null;
      try {
        candidateClient = await this.createConnectionForHost(originalWriter);
        const role: HostRole = await this.pluginService.getHostRole(candidateClient);
        if (role === HostRole.READER || this.failoverMode != FailoverMode.STRICT_READER) {
          const updatedHostInfo: HostInfo = this.pluginService.getHostInfoBuilder().copyFrom(originalWriter).withRole(role).build();
          const result = new ReaderFailoverResult(candidateClient, updatedHostInfo, true);
          candidateClient = null;
          return result;
        }

        if (role === HostRole.WRITER) {
          // Verify that writer has not been demoted, will not try to connect again.
          isOriginalWriterStillWriter = true;
        } else {
          logger.info(Messages.get("Failover2.strictReaderUnknownHostRole"));
        }

        await candidateClient.end();
        candidateClient = null;
      } catch {
        logger.info(Messages.get("Failover.unableToConnectToReader"));
      } finally {
        if (candidateClient) {
          await this.pluginService.abortTargetClient(candidateClient);
        }
      }
    }

    logger.error(Messages.get("Failover.timeoutError"));
    throw new InternalQueryTimeoutError(Messages.get("Failover.timeoutError"));
  }

  private async failoverWriter() {
    const telemetryFactory = this.pluginService.getTelemetryFactory();
    const telemetryContext = telemetryFactory.openTelemetryContext(Failover2Plugin.TELEMETRY_WRITER_FAILOVER, TelemetryTraceLevel.NESTED);
    this.failoverWriterTriggeredCounter.inc();

    try {
      logger.debug(Messages.get("Failover.startWriterFailover"));
      await telemetryContext.start(async () => {
        if (!(await this.pluginService.forceMonitoringRefresh(true, this.failoverTimeoutSettingMs))) {
          // Unable to establish SQL connection to writer node.
          this.logAndThrowError(Messages.get("Failover2.unableToFetchTopology"));
        }

        const hosts: HostInfo[] = this.pluginService.getAllHosts();

        let writerCandidateClient: ClientWrapper = null;
        const writerCandidateHostInfo: HostInfo = hosts.find((x) => x.role === HostRole.WRITER);

        const allowedHosts = this.pluginService.getHosts();
        if (!allowedHosts.some((hostInfo: HostInfo) => hostInfo.host === writerCandidateHostInfo?.host)) {
          const failoverErrorMessage = Messages.get(
            "Failover.newWriterNotAllowed",
            writerCandidateHostInfo ? writerCandidateHostInfo.host : "<null>",
            logTopology(allowedHosts, "[Failover.newWriterNotAllowed] ")
          );
          logger.error(failoverErrorMessage);
          throw new FailoverFailedError(failoverErrorMessage);
        }

        if (writerCandidateHostInfo) {
          try {
            writerCandidateClient = await this.createConnectionForHost(writerCandidateHostInfo);
          } catch (err) {
            this.logAndThrowError(Messages.get("Failover.unableToConnectToWriterDueToError", writerCandidateHostInfo.host, err.message));
          }
        }

        if (!writerCandidateClient) {
          this.logAndThrowError(Messages.get("Failover.unableToConnectToWriter"));
        }

        if ((await this.pluginService.getHostRole(writerCandidateClient)) !== HostRole.WRITER) {
          try {
            await writerCandidateClient?.end();
          } catch (error) {
            // Do nothing.
          }
          this.logAndThrowError(Messages.get("Failover2.failoverWriterConnectedToReader", writerCandidateHostInfo.host));
        }

        await this.pluginService.abortCurrentClient();
        await this.pluginService.setCurrentClient(writerCandidateClient, writerCandidateHostInfo);
        logger.info(Messages.get("Failover.establishedConnection", writerCandidateHostInfo.host));
        this.failoverWriterSuccessCounter.inc();
      });
    } finally {
      if (this.telemetryFailoverAdditionalTopTraceSetting) {
        await telemetryFactory.postCopy(telemetryContext, TelemetryTraceLevel.FORCE_TOP_LEVEL);
      }
    }
  }

  private async createConnectionForHost(hostInfo: HostInfo): Promise<ClientWrapper> {
    const copyProps = new Map<string, any>(this.properties);
    copyProps.set(WrapperProperties.HOST.name, hostInfo.host);
    return await this.pluginService.connect(hostInfo, copyProps, this);
  }

  async invalidateCurrentClient() {
    const client = this.pluginService.getCurrentClient();
    if (!client || !client.targetClient) {
      return;
    }

    if (this.pluginService.isInTransaction()) {
      this._isInTransaction = this.pluginService.isInTransaction();
      try {
        await ClientUtils.queryWithTimeout(client.targetClient.rollback(), this.properties);
      } catch (error) {
        // Do nothing.
      }
    }

    try {
      const isValid = await client.isValid();
      if (!isValid) {
        await this.pluginService.abortCurrentClient();
      }
    } catch (error) {
      // Do nothing.
    }
  }

  private canDirectExecute(methodName: string): boolean {
    return methodName === Failover2Plugin.METHOD_END;
  }

  protected initFailoverMode(): void {
    if (this.rdsUrlType) {
      return;
    }

    this.failoverMode = failoverModeFromValue(WrapperProperties.FAILOVER_MODE.get(this.properties));
    const initialHostInfo: HostInfo | undefined | null = this.hostListProviderService?.getInitialConnectionHostInfo();
    this.rdsUrlType = this.rdsHelper.identifyRdsType(initialHostInfo?.host);

    if (this.failoverMode === FailoverMode.UNKNOWN) {
      this.failoverMode = this.rdsUrlType === RdsUrlType.RDS_READER_CLUSTER ? FailoverMode.READER_OR_WRITER : FailoverMode.STRICT_WRITER;
    }

    logger.debug(Messages.get("Failover.parameterValue", "failoverMode", String(this.failoverMode)));
  }

  private shouldErrorTriggerClientSwitch(error: any): boolean {
    if (!this.isFailoverEnabled()) {
      logger.debug(Messages.get("Failover.failoverDisabled"));
      return false;
    }

    if (error instanceof UnavailableHostError) {
      return true;
    }

    if (error instanceof Error) {
      if (this.pluginService.isNetworkError(error)) {
        return true;
      }
      // A demoted writer returns read-only errors on writes, which must trigger failover.
      if (this.failoverMode === FailoverMode.STRICT_WRITER) {
        return this.pluginService.isReadOnlyConnectionError(error);
      }
    }

    return false;
  }

  private logAndThrowError(errorMessage: string) {
    logger.error(errorMessage);
    this.failoverWriterFailedCounter.inc();
    throw new FailoverFailedError(errorMessage);
  }
}
