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

import { HostInfo } from "../../../host_info";
import { AwsWrapperError, UnavailableHostError } from "../../../utils/errors";
import { PluginService } from "../../../plugin_service";
import { HostChangeOptions } from "../../../host_change_options";
import { OldConnectionSuggestionAction } from "../../../old_connection_suggestion_action";
import { RdsUtils } from "../../../utils/rds_utils";
import { AbstractConnectionPlugin } from "../../../abstract_connection_plugin";
import { RdsUrlType } from "../../../utils/rds_url_type";
import { HostAvailability } from "../../../host_availability/host_availability";
import { WrapperProperties } from "../../../wrapper_property";
import { ConnectionContext } from "../base/connection_context";
import { HostMonitorService, HostMonitorServiceImpl } from "../base/host_monitor_service";
import { logger, uniqueId } from "../../../../logutils";
import { Messages } from "../../../utils/messages";
import { HostListProvider } from "../../../host_list_provider/host_list_provider";
import { CanReleaseResources } from "../../../can_release_resources";
import { SubscribedMethodHelper } from "../../../utils/subscribed_method_helper";
import { ClientWrapper } from "../../../client_wrapper";
import { FullServicesContainer } from "../../../utils/full_services_container";
import { sleep } from "../../../utils/utils";

export class HostMonitoringConnectionPlugin extends AbstractConnectionPlugin implements CanReleaseResources {
  private static readonly UNHEALTHY_STATE = Symbol("unhealthy");

  id: string = uniqueId("_efmPlugin");
  protected readonly properties: Map<string, any>;
  protected readonly pluginService: PluginService;
  protected readonly rdsUtils: RdsUtils;
  protected readonly monitorService: HostMonitorService;
  private monitoringHostInfo: HostInfo | null = null;

  constructor(servicesContainer: FullServicesContainer, properties: Map<string, any>, monitorService?: HostMonitorService) {
    super();
    this.pluginService = servicesContainer.pluginService;
    this.properties = properties;
    this.rdsUtils = new RdsUtils();
    this.monitorService = monitorService ?? new HostMonitorServiceImpl(servicesContainer);
  }

  getSubscribedMethods(): Set<string> {
    return new Set<string>(["*"]);
  }

  async connect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    const targetClient = await connectFunc();
    if (targetClient != null) {
      const connectionHostInfo: HostInfo = this.pluginService.getRoutedHostInfo() ?? hostInfo;
      const type: RdsUrlType = this.rdsUtils.identifyRdsType(connectionHostInfo.host);
      if (type.isRdsCluster) {
        const identifiedHostInfo: HostInfo | null = await this.pluginService.identifyConnection(targetClient, connectionHostInfo);
        if (identifiedHostInfo) {
          this.pluginService.setRoutedHostInfo(identifiedHostInfo);
        }
      }
    }
    return targetClient;
  }

  async execute<T>(methodName: string, methodFunc: () => Promise<T>, methodArgs: any): Promise<T> {
    const isEnabled: boolean = WrapperProperties.FAILURE_DETECTION_ENABLED.get(this.properties);

    if (!isEnabled || !SubscribedMethodHelper.NETWORK_BOUND_METHODS.includes(methodName)) {
      return methodFunc();
    }

    const failureDetectionTimeMillis: number = WrapperProperties.FAILURE_DETECTION_TIME_MS.get(this.properties);
    const failureDetectionIntervalMillis: number = WrapperProperties.FAILURE_DETECTION_INTERVAL_MS.get(this.properties);
    const failureDetectionCount: number = WrapperProperties.FAILURE_DETECTION_COUNT.get(this.properties);

    let result: T;
    let context: ConnectionContext | null = null;

    try {
      logger.debug(Messages.get("HostMonitoringConnectionPlugin.activatedMonitoring", methodName));
      const monitoringHostInfo: HostInfo = await this.getMonitoringHostInfo();

      context = await this.monitorService.startMonitoring(
        this.pluginService.getCurrentClient().targetClient,
        monitoringHostInfo,
        this.properties,
        failureDetectionTimeMillis,
        failureDetectionIntervalMillis,
        failureDetectionCount
      );

      const methodPromise = methodFunc();
      const raceResult = await Promise.race([this.waitForUnhealthy(context), methodPromise]);
      if (raceResult === HostMonitoringConnectionPlugin.UNHEALTHY_STATE) {
        methodPromise.catch(() => {
          // Attach a no-op rejection handler to prevent it from throwing an unhandled promise rejection error when waitForUnhealthy times out first.
        });
        throw new AwsWrapperError("Host monitoring detected unhealthy host");
      }
      result = raceResult as T;
    } finally {
      if (context != null) {
        this.monitorService.stopMonitoring(context);
        logger.debug(Messages.get("HostMonitoringConnectionPlugin.monitoringDeactivated", methodName));

        if (context.isHostUnhealthy()) {
          const monitoringHostInfo = await this.getMonitoringHostInfo();
          this.pluginService.setAvailability(monitoringHostInfo, HostAvailability.NOT_AVAILABLE);
          const targetClient = this.pluginService.getCurrentClient().targetClient;
          let isClientValid = false;
          if (targetClient) {
            isClientValid = await this.pluginService.isClientValid(targetClient);
          }

          if (!targetClient || !isClientValid) {
            if (targetClient) {
              await this.pluginService.abortTargetClient(targetClient);
            }
            // eslint-disable-next-line no-unsafe-finally
            throw new UnavailableHostError(
              Messages.get("HostMonitoringConnectionPlugin.unavailableHost", monitoringHostInfo?.host ?? "Unknown host")
            );
          }
        }
      }
    }

    return result;
  }

  private async waitForUnhealthy(context: ConnectionContext): Promise<symbol> {
    while (!context.isHostUnhealthy() && context.isActiveContext()) {
      await sleep(100);
    }
    return HostMonitoringConnectionPlugin.UNHEALTHY_STATE;
  }

  private throwUnableToIdentifyConnection(host: HostInfo | null): never {
    const provider: HostListProvider | null = this.pluginService.getHostListProvider();
    throw new AwsWrapperError(
      Messages.get(
        "HostMonitoringConnectionPlugin.unableToIdentifyConnection",
        host != null ? host.host : "unknown host",
        provider != null ? provider.getHostProviderType() : "unknown provider"
      )
    );
  }

  async getMonitoringHostInfo(): Promise<HostInfo> {
    if (this.monitoringHostInfo) {
      return this.monitoringHostInfo;
    }
    this.monitoringHostInfo = this.pluginService.getRoutedHostInfo() ?? this.pluginService.getCurrentHostInfo();
    if (this.monitoringHostInfo == null) {
      this.throwUnableToIdentifyConnection(null);
    }
    const rdsUrlType: RdsUrlType = this.rdsUtils.identifyRdsType(this.monitoringHostInfo.host);

    try {
      if (rdsUrlType !== RdsUrlType.RDS_INSTANCE) {
        logger.debug(Messages.get("HostMonitoringConnectionPlugin.identifyClusterConnection"));
        const identifiedHostInfo: HostInfo | null = await this.pluginService.identifyConnection(
          this.pluginService.getCurrentClient().targetClient!,
          this.pluginService.getCurrentHostInfo()
        );
        // An endpoint that cannot be resolved to one instance, such as a cluster group or data group
        // endpoint that routes each query to a member cluster, is monitored as it is.
        if (identifiedHostInfo != null) {
          this.monitoringHostInfo = identifiedHostInfo;
          // Update identified HostInfo for the current connection
          await this.pluginService.setCurrentClient(this.pluginService.getCurrentClient().targetClient!, this.monitoringHostInfo);
        }
      }
    } catch (error: any) {
      if (!(error instanceof AwsWrapperError)) {
        logger.debug(Messages.get("HostMonitoringConnectionPlugin.errorIdentifyingConnection", error.message));
      }
      throw error;
    }
    return this.monitoringHostInfo;
  }

  async notifyConnectionChanged(changes: Set<HostChangeOptions>): Promise<OldConnectionSuggestionAction> {
    if (changes.has(HostChangeOptions.HOSTNAME) || changes.has(HostChangeOptions.HOST_CHANGED)) {
      this.monitoringHostInfo = null;
    }
    return OldConnectionSuggestionAction.NO_OPINION;
  }

  async releaseResources(): Promise<void> {
    await this.monitorService.releaseResources();
  }
}
