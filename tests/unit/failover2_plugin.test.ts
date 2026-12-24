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

import { AwsClient } from "../../common/lib/aws_client";
import {
  AwsWrapperError,
  FailoverFailedError,
  FailoverSuccessError,
  HostAvailability,
  HostInfo,
  HostRole,
  TransactionResolutionUnknownError
} from "../../common/lib";
import { SimpleHostAvailabilityStrategy } from "../../common/lib/host_availability/simple_host_availability_strategy";
import { HostInfoBuilder } from "../../common/lib/host_info_builder";
import { RdsHostListProvider } from "../../common/lib/host_list_provider/rds_host_list_provider";
import { PluginService, PluginServiceImpl } from "../../common/lib/plugin_service";
import { FailoverMode } from "../../common/lib/plugins/failover/failover_mode";
import { RdsUrlType } from "../../common/lib/utils/rds_url_type";
import { RdsUtils } from "../../common/lib/utils/rds_utils";
import { WrapperProperties } from "../../common/lib/wrapper_property";
import { AwsMySQLClient } from "../../mysql/lib";
import { anything, instance, mock, reset, spy, verify, when } from "ts-mockito";
import { Messages } from "../../common/lib/utils/messages";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { MySQLClientWrapper } from "../../common/lib/mysql_client_wrapper";
import { MySQL2DriverDialect } from "../../mysql/lib/dialect/mysql2_driver_dialect";
import { DriverDialect } from "../../common/lib/driver_dialect/driver_dialect";
import { Failover2Plugin } from "../../common/lib/plugins/failover2/failover2_plugin";
import { FullServicesContainer } from "../../common/lib/utils/full_services_container";

const builder = new HostInfoBuilder({ hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy() });

const mockPluginService: PluginServiceImpl = mock(PluginServiceImpl);
const mockAwsClient: AwsClient = mock(AwsClient);
const mockMySQLClient: AwsClient = mock(AwsMySQLClient);
const mockHostInfo: HostInfo = mock(HostInfo);
const mockRdsHostListProvider: RdsHostListProvider = mock(RdsHostListProvider);
const mockDriverDialect: DriverDialect = mock(MySQL2DriverDialect);

const mockClientWrapper = new MySQLClientWrapper(undefined, mockHostInfo, new Map<string, any>(), mockDriverDialect);

const properties: Map<string, any> = new Map();

let plugin: Failover2Plugin;

function initializePlugin(mockPluginServiceInstance: PluginService): void {
  const mockContainer = {
    pluginService: mockPluginServiceInstance
  } as unknown as FullServicesContainer;
  plugin = new Failover2Plugin(mockContainer, properties, new RdsUtils());
}

describe("reader failover handler", () => {
  beforeEach(() => {
    when(mockRdsHostListProvider.getRdsUrlType()).thenReturn(RdsUrlType.RDS_WRITER_CLUSTER);
    when(mockPluginService.getHostListProvider()).thenReturn(instance(mockRdsHostListProvider));
    when(mockPluginService.getCurrentClient()).thenReturn(instance(mockAwsClient));
    when(mockPluginService.abortCurrentClient()).thenResolve();
    when(mockPluginService.getTelemetryFactory()).thenReturn(new NullTelemetryFactory());
    properties.clear();
  });

  afterEach(() => {
    reset(mockAwsClient);
    reset(mockMySQLClient);
    reset(mockHostInfo);
    reset(mockPluginService);
    reset(mockRdsHostListProvider);
  });

  it("test failover - failover reader", async () => {
    when(mockPluginService.isInTransaction()).thenReturn(true);
    initializePlugin(instance(mockPluginService));

    const spyPlugin: Failover2Plugin = spy(plugin);
    when(spyPlugin.failoverWriter()).thenResolve();
    plugin.failoverMode = FailoverMode.STRICT_WRITER;

    await expect(plugin.failover()).rejects.toThrow(
      new TransactionResolutionUnknownError(Messages.get("Failover.transactionResolutionUnknownError"))
    );

    verify(spyPlugin.failoverWriter()).once();
  });

  it("test failover - failover writer", async () => {
    when(mockPluginService.isInTransaction()).thenReturn(false);
    initializePlugin(instance(mockPluginService));

    const spyPlugin: Failover2Plugin = spy(plugin);
    when(spyPlugin.failoverReader()).thenResolve();
    plugin.failoverMode = FailoverMode.READER_OR_WRITER;

    await expect(plugin.failover()).rejects.toThrow(new FailoverSuccessError(Messages.get("Failover.connectionChangedError")));

    verify(spyPlugin.failoverReader()).once();
  });

  it("test failover reader success", async () => {
    const hostInfo = builder.withHost("hostA").withRole(HostRole.READER).build();
    const hosts = [hostInfo];

    when(mockHostInfo.getRawAvailability()).thenReturn(HostAvailability.AVAILABLE);
    when(mockPluginService.getHosts()).thenReturn(hosts);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenReturn(mockHostInfo);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(mockClientWrapper);
    when(mockPluginService.getHostRole(mockClientWrapper)).thenResolve(HostRole.READER);
    when(mockPluginService.getHostInfoBuilder()).thenReturn(builder);

    const mockPluginServiceInstance = instance(mockPluginService);
    const mockHostInfoInstance = instance(mockHostInfo);

    initializePlugin(mockPluginServiceInstance);
    plugin.initHostProvider(mockHostInfoInstance, properties, mockPluginServiceInstance, () => {});

    await plugin.failoverReader();

    verify(mockPluginService.setCurrentClient(mockClientWrapper, anything())).once();
  });

  async function failoverReaderCountingTimerTicks(): Promise<number> {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    try {
      await expect(plugin.failoverReader()).rejects.toThrow(FailoverFailedError);
    } finally {
      clearInterval(timer);
    }
    return ticks;
  }

  it("test failover reader - retries the original readers each round without blocking the event loop", async () => {
    const readerA = builder.withHost("readerA").withRole(HostRole.READER).build();
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 500);

    when(mockPluginService.getHosts()).thenReturn([readerA]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenCall(
      (role: HostRole, strategy: string, hosts: HostInfo[]) => hosts[0]
    );
    when(mockPluginService.connect(anything(), anything(), anything())).thenReject(new AwsWrapperError("connection refused"));

    initializePlugin(instance(mockPluginService));

    const ticks = await failoverReaderCountingTimerTicks();

    expect(ticks).toBeGreaterThan(0);
    // The reader that failed in the first round is tried again in the later rounds.
    verify(mockPluginService.connect(readerA, anything(), anything())).atLeast(2);
  });

  it("test failover reader - does not block the event loop when no reader can be selected", async () => {
    const readerA = builder.withHost("readerA").withRole(HostRole.READER).build();
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 500);

    when(mockPluginService.getHosts()).thenReturn([readerA]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenThrow(new AwsWrapperError("No hosts available"));

    initializePlugin(instance(mockPluginService));

    const ticks = await failoverReaderCountingTimerTicks();

    expect(ticks).toBeGreaterThan(0);
    verify(mockPluginService.connect(anything(), anything(), anything())).never();
  });

  it("test failover reader - picks up a reader that only appears in a later round", async () => {
    const readerA = builder.withHost("readerA").withRole(HostRole.READER).build();
    const readerB = builder.withHost("readerB").withRole(HostRole.READER).build();
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 2000);

    when(mockPluginService.getHosts()).thenReturn([readerA], [readerB]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenCall(
      (role: HostRole, strategy: string, hosts: HostInfo[]) => hosts[0]
    );
    when(mockPluginService.connect(readerA, anything(), anything())).thenReject(new AwsWrapperError("connection refused"));
    when(mockPluginService.connect(readerB, anything(), anything())).thenResolve(mockClientWrapper);
    when(mockPluginService.getHostRole(mockClientWrapper)).thenResolve(HostRole.READER);
    when(mockPluginService.getHostInfoBuilder()).thenReturn(builder);

    initializePlugin(instance(mockPluginService));

    await plugin.failoverReader();

    verify(mockPluginService.connect(readerB, anything(), anything())).once();
    verify(mockPluginService.setCurrentClient(mockClientWrapper, anything())).once();
  });

  it("test failover reader - aborts a candidate whose role query fails", async () => {
    const readerA = builder.withHost("readerA").withRole(HostRole.READER).build();
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 300);

    when(mockPluginService.getHosts()).thenReturn([readerA]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenCall(
      (role: HostRole, strategy: string, hosts: HostInfo[]) => hosts[0]
    );
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(mockClientWrapper);
    when(mockPluginService.getHostRole(mockClientWrapper)).thenReject(new AwsWrapperError("role query failed"));

    initializePlugin(instance(mockPluginService));

    await expect(plugin.failoverReader()).rejects.toThrow(FailoverFailedError);

    verify(mockPluginService.abortTargetClient(mockClientWrapper)).atLeast(1);
  });

  it("test failover reader - tries every reader when the selector returns a host object not held in the list", async () => {
    const readerA = builder.withHost("readerA").withRole(HostRole.READER).build();
    const readerB = builder.withHost("readerB").withRole(HostRole.READER).build();
    const readerC = builder.withHost("readerC").withRole(HostRole.READER).build();
    const attemptedHosts: string[] = [];
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 300);

    when(mockPluginService.getHosts()).thenReturn([readerA, readerB, readerC]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenCall(
      (role: HostRole, strategy: string, hosts: HostInfo[]) => builder.withHost(hosts[0].host).withRole(HostRole.READER).build()
    );
    when(mockPluginService.connect(anything(), anything(), anything())).thenCall((host: HostInfo) => {
      attemptedHosts.push(host.host);
      return Promise.reject(new AwsWrapperError("connection refused"));
    });

    initializePlugin(instance(mockPluginService));

    await expect(plugin.failoverReader()).rejects.toThrow(FailoverFailedError);

    expect(new Set(attemptedHosts)).toEqual(new Set(["readerA", "readerB", "readerC"]));
  });

  it("test failover reader - tries the original writer once per round", async () => {
    const readerA = builder.withHost("readerA").withRole(HostRole.READER).build();
    const writer = builder.withHost("writer").withRole(HostRole.WRITER).build();
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 300);

    when(mockPluginService.getHosts()).thenReturn([readerA, writer]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);
    when(mockPluginService.getHostInfoByStrategy(HostRole.READER, anything(), anything())).thenCall(
      (role: HostRole, strategy: string, hosts: HostInfo[]) => hosts[0]
    );
    when(mockPluginService.connect(anything(), anything(), anything())).thenReject(new AwsWrapperError("connection refused"));

    initializePlugin(instance(mockPluginService));

    await expect(plugin.failoverReader()).rejects.toThrow(FailoverFailedError);

    verify(mockPluginService.connect(writer, anything(), anything())).atLeast(1);
  });

  it("test failover reader - never attempts a connection when topology holds no writer", async () => {
    properties.set(WrapperProperties.FAILOVER_TIMEOUT_MS.name, 300);

    when(mockPluginService.getHosts()).thenReturn([]);
    when(mockPluginService.forceMonitoringRefresh(false, anything())).thenResolve(true);

    initializePlugin(instance(mockPluginService));

    await expect(plugin.failoverReader()).rejects.toThrow(FailoverFailedError);

    verify(mockPluginService.connect(anything(), anything(), anything())).never();
  });

  it("test failover reader - connection throws error", async () => {
    const hostInfo = builder.withHost("hostA").build();
    const hosts = [hostInfo];
    const test = new AwsWrapperError("test");

    when(mockHostInfo.getRawAvailability()).thenReturn(HostAvailability.AVAILABLE);
    when(mockPluginService.getHosts()).thenReturn(hosts);
    when(mockPluginService.getAllHosts()).thenReturn(hosts);
    when(mockPluginService.forceMonitoringRefresh(true, anything())).thenResolve(true);
    when(mockPluginService.connect(mockHostInfo, anything(), anything())).thenReject(test);

    const mockHostInfoInstance = instance(mockHostInfo);
    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);
    plugin.initHostProvider(mockHostInfoInstance, properties, mockPluginServiceInstance, () => {});

    try {
      await plugin.failoverWriter();
      throw new Error("Expected a FailoverFailedError to be thrown");
    } catch (error) {
      if (!(error instanceof FailoverFailedError)) {
        throw new Error("Expected a FailoverFailedError to be thrown");
      }
    }
  });

  it("test failover writer failed - topology update throws error", async () => {
    const hostInfo = builder.withHost("hostA").build();
    const hosts = [hostInfo];

    when(mockPluginService.getHosts()).thenReturn(hosts);
    when(mockPluginService.forceMonitoringRefresh(true, anything())).thenResolve(false);

    const mockHostInfoInstance = instance(mockHostInfo);
    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);
    plugin.initHostProvider(mockHostInfoInstance, properties, mockPluginServiceInstance, () => {});

    try {
      await plugin.failoverWriter();
      throw new Error("Expected a FailoverFailedError to be thrown");
    } catch (error) {
      if (!(error instanceof FailoverFailedError)) {
        throw new Error("Expected a FailoverFailedError to be thrown");
      }
    }
  });

  it("test failover writer failed - failover with no result", async () => {
    const hostInfo = builder.withHost("hostA").build();
    const hosts = [hostInfo];

    when(mockPluginService.getHosts()).thenReturn(hosts);
    when(mockPluginService.getAllHosts()).thenReturn(hosts);
    when(mockPluginService.forceMonitoringRefresh(true, anything())).thenResolve(true);
    when(mockPluginService.connect(mockHostInfo, anything())).thenResolve(null);

    const mockHostInfoInstance = instance(mockHostInfo);
    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);
    plugin.initHostProvider(mockHostInfoInstance, properties, mockPluginServiceInstance, () => {});

    try {
      await plugin.failoverWriter();
      throw new Error("Expected a FailoverFailedError to be thrown");
    } catch (error) {
      if (!(error instanceof FailoverFailedError)) {
        throw new Error("Expected a FailoverFailedError to be thrown");
      }
    }

    verify(mockPluginService.forceMonitoringRefresh(true, anything())).once();
    verify(mockPluginService.setCurrentClient(anything(), anything())).never();
  });

  it("test failover writer success", async () => {
    const hostInfo = builder.withHost("hostA").withRole(HostRole.WRITER).build();
    const hosts = [hostInfo];

    when(mockPluginService.getHosts()).thenReturn(hosts);
    when(mockPluginService.getAllHosts()).thenReturn(hosts);
    when(mockPluginService.forceMonitoringRefresh(true, anything())).thenResolve(true);
    when(mockPluginService.connect(hostInfo, anything(), anything())).thenResolve(mockClientWrapper);
    when(mockPluginService.getHostRole(mockClientWrapper)).thenResolve(HostRole.WRITER);

    const mockPluginServiceInstance = instance(mockPluginService);
    const mockHostInfoInstance = instance(mockHostInfo);

    initializePlugin(mockPluginServiceInstance);
    plugin.initHostProvider(mockHostInfoInstance, properties, mockPluginServiceInstance, () => {});

    await plugin.failoverWriter();

    verify(mockPluginService.forceMonitoringRefresh(true, anything())).once();
    verify(mockPluginService.setCurrentClient(mockClientWrapper, hostInfo)).once();
  });

  it("test invalid current connection - no connection", async () => {
    when(mockAwsClient.targetClient).thenReturn(undefined);
    const mockAwsClientInstance = instance(mockAwsClient);

    when(mockPluginService.getCurrentClient()).thenReturn(mockAwsClientInstance);
    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);
    await plugin.invalidateCurrentClient();

    verify(mockPluginService.getCurrentHostInfo()).never();
  });

  it("test invalidate current connection - in transaction", async () => {
    when(mockMySQLClient.targetClient).thenReturn(mockClientWrapper);
    when(mockPluginService.getCurrentClient()).thenReturn(instance(mockMySQLClient));
    when(mockPluginService.isInTransaction()).thenReturn(true);
    when(mockHostInfo.host).thenReturn("host");
    when(mockHostInfo.port).thenReturn(123);
    when(mockHostInfo.role).thenReturn(HostRole.READER);

    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);
    const spyTarget = spy(mockClientWrapper);
    when(spyTarget.rollback()).thenResolve();
    await plugin.invalidateCurrentClient();
    verify(spyTarget.rollback()).once();
    verify(mockMySQLClient.rollback()).never();

    when(spyTarget.rollback()).thenReject(new AwsWrapperError());
    await plugin.invalidateCurrentClient();
  });

  it("test invalidate current connection - not in transaction", async () => {
    when(mockMySQLClient.targetClient).thenReturn(mockClientWrapper);
    when(mockPluginService.getCurrentClient()).thenReturn(instance(mockMySQLClient));
    when(mockPluginService.isInTransaction()).thenReturn(false);
    when(mockHostInfo.host).thenReturn("host");
    when(mockHostInfo.port).thenReturn(123);
    when(mockHostInfo.role).thenReturn(HostRole.READER);

    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);
    await plugin.invalidateCurrentClient();

    verify(mockPluginService.isInTransaction()).once();
  });

  it("test invalidate current connection - with open connection", async () => {
    when(mockMySQLClient.targetClient).thenReturn(mockClientWrapper);
    when(mockMySQLClient.isValid()).thenResolve(false);
    const mockMySQLClientInstance = instance(mockMySQLClient);

    when(mockPluginService.getCurrentClient()).thenReturn(mockMySQLClientInstance);
    when(mockPluginService.isInTransaction()).thenReturn(false);

    when(mockHostInfo.host).thenReturn("host");
    when(mockHostInfo.port).thenReturn(123);
    when(mockHostInfo.role).thenReturn(HostRole.READER);

    const mockPluginServiceInstance = instance(mockPluginService);

    initializePlugin(mockPluginServiceInstance);

    await plugin.invalidateCurrentClient();

    when(mockPluginService.abortCurrentClient()).thenThrow(new Error("test"));

    await plugin.invalidateCurrentClient();

    verify(mockPluginService.abortCurrentClient()).twice();
  });

  it("test execute", async () => {
    properties.set(WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.name, false);
    let count = 0;
    const mockFunction = () => {
      count++;
      return Promise.resolve();
    };

    const mockPluginServiceInstance = instance(mockPluginService);
    initializePlugin(mockPluginServiceInstance);
    await plugin.execute("query", mockFunction);

    properties.set(WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.name, true);
    initializePlugin(mockPluginServiceInstance);
    await plugin.execute("end", mockFunction);

    expect(count).toStrictEqual(2);
    verify(mockRdsHostListProvider.getRdsUrlType()).never();
  });

  it("test execute - read-only error triggers failover in strict-writer mode", async () => {
    properties.set(WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.name, true);
    when(mockPluginService.getAllHosts()).thenReturn([builder.withHost("hostA").build()]);
    when(mockPluginService.getCurrentHostInfo()).thenReturn(null);
    when(mockPluginService.isNetworkError(anything())).thenReturn(false);
    when(mockPluginService.isReadOnlyConnectionError(anything())).thenReturn(true);

    initializePlugin(instance(mockPluginService));
    const spyPlugin: Failover2Plugin = spy(plugin);
    when(spyPlugin.failover()).thenResolve();
    plugin.failoverMode = FailoverMode.STRICT_WRITER;

    const readOnlyError = new Error("read only");
    await expect(plugin.execute("query", () => Promise.reject(readOnlyError))).rejects.toBe(readOnlyError);

    verify(spyPlugin.failover()).once();
  });

  it("test execute - read-only error does not trigger failover outside strict-writer mode", async () => {
    properties.set(WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.name, true);
    when(mockPluginService.getAllHosts()).thenReturn([builder.withHost("hostA").build()]);
    when(mockPluginService.isNetworkError(anything())).thenReturn(false);
    when(mockPluginService.isReadOnlyConnectionError(anything())).thenReturn(true);

    initializePlugin(instance(mockPluginService));
    const spyPlugin: Failover2Plugin = spy(plugin);
    when(spyPlugin.failover()).thenResolve();
    plugin.failoverMode = FailoverMode.READER_OR_WRITER;

    const readOnlyError = new Error("read only");
    await expect(plugin.execute("query", () => Promise.reject(readOnlyError))).rejects.toBe(readOnlyError);

    verify(spyPlugin.failover()).never();
  });

  it("subscribes to every call that can lose the connection", () => {
    initializePlugin(instance(mockPluginService));

    expect([...plugin.getSubscribedMethods()]).toEqual(
      expect.arrayContaining(["query", "execute", "prepare", "beginTransaction", "commit", "rollback"])
    );
  });

  it("test execute - network error triggers failover regardless of mode", async () => {
    properties.set(WrapperProperties.ENABLE_CLUSTER_AWARE_FAILOVER.name, true);
    when(mockPluginService.getAllHosts()).thenReturn([builder.withHost("hostA").build()]);
    when(mockPluginService.getCurrentHostInfo()).thenReturn(null);
    when(mockPluginService.isNetworkError(anything())).thenReturn(true);

    initializePlugin(instance(mockPluginService));
    const spyPlugin: Failover2Plugin = spy(plugin);
    when(spyPlugin.failover()).thenResolve();
    plugin.failoverMode = FailoverMode.READER_OR_WRITER;

    const networkError = new Error("network");
    await expect(plugin.execute("query", () => Promise.reject(networkError))).rejects.toBe(networkError);

    verify(spyPlugin.failover()).once();
  });
});
