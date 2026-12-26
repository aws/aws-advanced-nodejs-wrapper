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

import { AuroraInitialConnectionStrategyPlugin } from "../../common/lib/plugins/aurora_initial_connection_strategy_plugin";
import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { anything, instance, mock, reset, spy, verify, when } from "ts-mockito";
import { WrapperProperties } from "../../common/lib/wrapper_property";
import { HostInfoBuilder } from "../../common/lib/host_info_builder";
import { SimpleHostAvailabilityStrategy } from "../../common/lib/host_availability/simple_host_availability_strategy";
import { RdsUrlType } from "../../common/lib/utils/rds_url_type";
import { RdsUtils } from "../../common/lib/utils/rds_utils";
import { HostListProviderService } from "../../common/lib/host_list_provider_service";
import { AwsWrapperError, HostInfo, HostRole } from "../../common/lib";
import { ClientWrapper } from "../../common/lib/client_wrapper";
import { MySQLClientWrapper } from "../../common/lib/mysql_client_wrapper";
import { jest } from "@jest/globals";
import { PgClientWrapper } from "../../common/lib/pg_client_wrapper";
import { MySQL2DriverDialect } from "../../mysql/lib/dialect/mysql2_driver_dialect";

const mockPluginService = mock(PluginServiceImpl);
const mockHostListProviderService = mock<HostListProviderService>();
const mockRdsUtils = mock(RdsUtils);
const mockReaderHostInfo = mock(HostInfo);
const mockFunc = jest.fn(() => {
  return Promise.resolve(instance(mock(PgClientWrapper)));
});

const mockFuncUndefined = jest.fn(() => {
  return Promise.resolve(undefined);
});

const hostInfoBuilder = new HostInfoBuilder({ hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy() });
const hostInfo = hostInfoBuilder.withHost("host").build();

const writerHostInfo = hostInfoBuilder.withHost("host").withRole(HostRole.WRITER).build();
const readerHostInfo = hostInfoBuilder.withHost("host").withHost(HostRole.READER).build();

describe("Aurora initial connection strategy plugin", () => {
  let props: Map<string, any>;
  let plugin: AuroraInitialConnectionStrategyPlugin;
  let writerClient: ClientWrapper;
  let readerClient: ClientWrapper;

  beforeEach(() => {
    props = new Map<string, any>();
    plugin = new AuroraInitialConnectionStrategyPlugin(instance(mockPluginService));
    plugin["rdsUtils"] = instance(mockRdsUtils);
    plugin.initHostProvider(hostInfo, props, instance(mockHostListProviderService), mockFunc);
    WrapperProperties.OPEN_CONNECTION_RETRY_TIMEOUT_MS.set(props, 1000);

    writerClient = new MySQLClientWrapper(undefined, writerHostInfo, new Map<string, any>(), new MySQL2DriverDialect());
    readerClient = new MySQLClientWrapper(undefined, readerHostInfo, new Map<string, any>(), new MySQL2DriverDialect());
  });

  afterEach(() => {
    reset(mockRdsUtils);
    reset(mockPluginService);
    reset(mockHostListProviderService);
    reset(mockReaderHostInfo);
  });

  it("test non rds cluster", async () => {
    const spyPlugin = spy(new AuroraInitialConnectionStrategyPlugin(instance(mockPluginService)));
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_INSTANCE);

    await spyPlugin.connect(hostInfo, props, true, mockFunc);
    verify(spyPlugin.getVerifiedReaderClient(props, true, mockFunc)).never();
    verify(spyPlugin.getVerifiedWriterClient(props, true, mockFunc)).never();
  });

  it("test invalid reader strategy", async () => {
    WrapperProperties.READER_HOST_SELECTOR_STRATEGY.set(props, "invalidStrategy");
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_READER_CLUSTER);

    await expect(plugin.connect(hostInfo, props, true, mockFunc)).rejects.toThrow(Error);
  });

  it("test writer - not found", async () => {
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_WRITER_CLUSTER);
    when(mockPluginService.getAllHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.READER).build()]);
    expect(await plugin.connect(hostInfo, props, true, mockFuncUndefined)).toBe(undefined);
  });

  it("test writer - resolves to reader", async () => {
    const fallbackClient = instance(mock(PgClientWrapper));
    const connectFunc = jest.fn(() => Promise.resolve(fallbackClient));
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_WRITER_CLUSTER);
    when(mockPluginService.getAllHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.WRITER).build()]);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(instance(readerClient));

    expect(await plugin.connect(hostInfo, props, true, connectFunc)).toBe(fallbackClient);
  });

  it("test reader - role never verified within the retry budget", async () => {
    const fallbackClient = instance(mock(PgClientWrapper));
    const connectFunc = jest.fn(() => Promise.resolve(fallbackClient));
    const readerCandidate = hostInfoBuilder.withHost("reader-instance").withRole(HostRole.READER).build();
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_READER_CLUSTER);
    when(mockRdsUtils.isRdsClusterDns(anything())).thenReturn(false);
    when(mockPluginService.getAllHosts()).thenReturn([readerCandidate]);
    when(mockPluginService.getHosts()).thenReturn([readerCandidate]);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);
    when(mockPluginService.getHostInfoByStrategy(anything(), anything(), anything())).thenReturn(readerCandidate);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(writerClient);
    when(mockPluginService.getHostRole(writerClient)).thenResolve(HostRole.WRITER);

    expect(await plugin.connect(hostInfo, props, true, connectFunc)).toBe(fallbackClient);
  });

  it("test writer - resolve to writer", async () => {
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_WRITER_CLUSTER);
    when(mockPluginService.getAllHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.WRITER).build()]);
    when(mockPluginService.getHostRole(writerClient)).thenReturn(Promise.resolve(HostRole.WRITER));
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(writerClient);

    expect(await plugin.connect(hostInfo, props, true, mockFunc)).toBe(writerClient);
    verify(mockPluginService.forceRefreshHostList()).never();
  });

  it("test reader - not found", async () => {
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_READER_CLUSTER);
    when(mockPluginService.getHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.WRITER).build()]);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);
    expect(await plugin.connect(hostInfo, props, true, mockFuncUndefined)).toBe(undefined);
  });

  it("test reader - resolves to reader", async () => {
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_READER_CLUSTER);
    when(mockPluginService.getHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.READER).build()]);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(readerClient);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);
    when(mockPluginService.getHostRole(readerClient)).thenReturn(Promise.resolve(HostRole.READER));
    when(mockPluginService.getHostInfoByStrategy(anything(), anything(), anything())).thenReturn(instance(mockReaderHostInfo));

    expect(await plugin.connect(hostInfo, props, true, mockFunc)).toBe(readerClient);
    verify(mockPluginService.forceRefreshHostList()).never();
  });

  it.each(["writer", "reader"])("skips %s role verification when verifyOpenedConnectionType is none", async (role) => {
    WrapperProperties.VERIFY_OPENED_CONNECTION_ROLE.set(props, "none");
    const isReader = role === "reader";
    const candidate = hostInfoBuilder
      .withHost("instance")
      .withRole(isReader ? HostRole.READER : HostRole.WRITER)
      .build();
    const client = isReader ? readerClient : writerClient;
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(isReader ? RdsUrlType.RDS_READER_CLUSTER : RdsUrlType.RDS_WRITER_CLUSTER);
    when(mockPluginService.getAllHosts()).thenReturn([candidate]);
    when(mockPluginService.getHosts()).thenReturn([candidate]);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);
    when(mockPluginService.getHostInfoByStrategy(anything(), anything(), anything())).thenReturn(candidate);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(client);
    // A contradictory role must be ignored when verification is disabled.
    when(mockPluginService.getHostRole(client)).thenResolve(isReader ? HostRole.WRITER : HostRole.READER);

    expect(await plugin.connect(hostInfo, props, true, mockFunc)).toBe(client);
    verify(mockPluginService.getHostRole(anything())).never();
    verify(mockPluginService.forceRefreshHostList()).never();
    verify(mockPluginService.setRoutedHostInfo(candidate)).once();
  });

  it.each(["writer", "reader"])("does not retry on a topology role mismatch for %s when verifyOpenedConnectionType is none", async (role) => {
    WrapperProperties.VERIFY_OPENED_CONNECTION_ROLE.set(props, "none");
    const isReader = role === "reader";
    // No candidate is found up front, and the identified host reports the opposite role.
    const identified = hostInfoBuilder
      .withHost("instance")
      .withRole(isReader ? HostRole.WRITER : HostRole.READER)
      .build();
    const client = isReader ? writerClient : readerClient;
    const connectFunc = jest.fn(() => Promise.resolve(client));
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(isReader ? RdsUrlType.RDS_READER_CLUSTER : RdsUrlType.RDS_WRITER_CLUSTER);
    // For the reader case the cluster has a reader, so the "no readers" fallback does not apply.
    when(mockPluginService.getAllHosts()).thenReturn(isReader ? [hostInfoBuilder.withHost("reader").withRole(HostRole.READER).build()] : []);
    when(mockPluginService.getHosts()).thenReturn([]);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);
    when(mockPluginService.getHostInfoByStrategy(anything(), anything(), anything())).thenReturn(undefined);
    when(mockPluginService.identifyConnection(anything())).thenResolve(identified);

    expect(await plugin.connect(hostInfo, props, true, connectFunc)).toBe(client);
    expect(connectFunc).toHaveBeenCalledTimes(1);
    verify(mockPluginService.abortTargetClient(anything())).never();
    verify(mockPluginService.setRoutedHostInfo(identified)).once();
  });

  describe("writer cluster endpoint role verification", () => {
    const writerInstance = hostInfoBuilder.withHost("writer-instance").withRole(HostRole.WRITER).build();

    function setup(sameRegion: boolean) {
      const client = instance(mock(PgClientWrapper));
      when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_WRITER_CLUSTER);
      when(mockRdsUtils.isRdsClusterDns(anything())).thenReturn(false);
      when(mockRdsUtils.isRdsInstance(anything())).thenReturn(true);
      when(mockRdsUtils.isSameRegion(anything(), anything())).thenReturn(sameRegion);
      when(mockPluginService.getAllHosts()).thenReturn([writerInstance]);
      when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(client);
      // The connection reports a reader, which would normally trigger a retry.
      when(mockPluginService.getHostRole(client)).thenResolve(HostRole.READER);
      return client;
    }

    it("skips verification for an inactive writer endpoint when verifyInactiveClusterWriterEndpointConnectionType is none", async () => {
      WrapperProperties.VERIFY_INACTIVE_CLUSTER_WRITER_CONNECTION_ROLE.set(props, "none");
      const client = setup(false);

      expect(await plugin.connect(hostInfo, props, true, mockFunc)).toBe(client);
      verify(mockPluginService.getHostRole(anything())).never();
      verify(mockPluginService.setRoutedHostInfo(writerInstance)).once();
    });

    it("still verifies an active writer endpoint when verifyInactiveClusterWriterEndpointConnectionType is none", async () => {
      WrapperProperties.VERIFY_INACTIVE_CLUSTER_WRITER_CONNECTION_ROLE.set(props, "none");
      WrapperProperties.OPEN_CONNECTION_RETRY_TIMEOUT_MS.set(props, 1);
      setup(true);

      await plugin.connect(hostInfo, props, true, mockFunc);
      verify(mockPluginService.getHostRole(anything())).atLeast(1);
    });

    it("verifies an inactive writer endpoint by default", async () => {
      WrapperProperties.OPEN_CONNECTION_RETRY_TIMEOUT_MS.set(props, 1);
      setup(false);

      await plugin.connect(hostInfo, props, true, mockFunc);
      verify(mockPluginService.getHostRole(anything())).atLeast(1);
    });

    it("lets an explicit verifyOpenedConnectionType override verifyInactiveClusterWriterEndpointConnectionType", async () => {
      WrapperProperties.VERIFY_OPENED_CONNECTION_ROLE.set(props, "writer");
      WrapperProperties.VERIFY_INACTIVE_CLUSTER_WRITER_CONNECTION_ROLE.set(props, "none");
      WrapperProperties.OPEN_CONNECTION_RETRY_TIMEOUT_MS.set(props, 1);
      setup(false);

      await plugin.connect(hostInfo, props, true, mockFunc);
      verify(mockPluginService.getHostRole(anything())).atLeast(1);
    });
  });

  it("test reader - resolves to writer", async () => {
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_READER_CLUSTER);
    when(mockPluginService.getHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.READER).build()]);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(writerClient);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);

    expect(await plugin.connect(hostInfo, props, true, mockFuncUndefined)).toBe(undefined);
  });

  it("test reader - return writer", async () => {
    when(mockRdsUtils.identifyRdsType(anything())).thenReturn(RdsUrlType.RDS_READER_CLUSTER);
    // The cluster has no reader instances, so hasNoReaders() is true and the plugin falls back to
    // returning the writer connection (simulating Aurora reader-cluster-endpoint behavior).
    when(mockPluginService.getAllHosts()).thenReturn([hostInfoBuilder.withRole(HostRole.WRITER).build()]);
    when(mockPluginService.connect(anything(), anything(), anything())).thenResolve(writerClient);
    when(mockPluginService.acceptsStrategy(anything(), anything())).thenReturn(true);
    when(mockPluginService.getHostRole(writerClient)).thenReturn(Promise.resolve(HostRole.WRITER));
    when(mockPluginService.getHostInfoByStrategy(anything(), anything(), anything())).thenReturn(instance(mockReaderHostInfo));

    expect(await plugin.connect(hostInfo, props, true, mockFunc)).toBe(writerClient);
  });
});
