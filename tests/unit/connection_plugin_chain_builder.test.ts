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

import { WrapperProperties } from "../../common/lib/wrapper_property";
import { instance, mock, when } from "ts-mockito";
import { ConnectionPluginChainBuilder } from "../../common/lib/connection_plugin_chain_builder";
import { PluginService, PluginServiceImpl } from "../../common/lib/plugin_service";
import { ConnectionProvider, PluginManager } from "../../common/lib";
import { DriverConnectionProvider } from "../../common/lib/driver_connection_provider";
import { FailoverPlugin } from "../../common/lib/plugins/failover/failover_plugin";
import { IamAuthenticationPlugin } from "../../common/lib/authentication/iam_authentication_plugin";
import { DefaultPlugin } from "../../common/lib/plugins/default_plugin";
import { ExecuteTimePlugin } from "../../common/lib/plugins/execute_time_plugin";
import { ConnectTimePlugin } from "../../common/lib/plugins/connect_time_plugin";
import { StaleDnsPlugin } from "../../common/lib/plugins/stale_dns/stale_dns_plugin";
import { ConnectionProviderManager } from "../../common/lib/connection_provider_manager";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { AbstractConnectionPlugin } from "../../common/lib/abstract_connection_plugin";
import { ConnectionPluginFactory } from "../../common/lib/plugin_factory";
import { FullServicesContainer } from "../../common/lib/utils/full_services_container";
import { ConnectionLifetimePlugin } from "../../common/lib/plugins/connection_lifetime_plugin";

const mockPluginService: PluginServiceImpl = mock(PluginServiceImpl);
const mockPluginServiceInstance: PluginService = instance(mockPluginService);
const mockDefaultConnProvider: ConnectionProvider = mock(DriverConnectionProvider);
const mockEffectiveConnProvider: ConnectionProvider = mock(DriverConnectionProvider);

const mockServicesContainer: FullServicesContainer = {
  pluginService: mockPluginServiceInstance,
  telemetryFactory: new NullTelemetryFactory()
} as unknown as FullServicesContainer;

describe("testConnectionPluginChainBuilder", () => {
  beforeAll(() => {
    when(mockPluginService.getTelemetryFactory()).thenReturn(new NullTelemetryFactory());
  });

  afterEach(async () => {
    await PluginManager.releaseResources();
  });

  it.each([["iam,staleDns,failover"], ["iam,  staleDns,    failover"]])("sort plugins", async (plugins) => {
    const props = new Map();
    props.set(WrapperProperties.PLUGINS.name, plugins);

    const result = await ConnectionPluginChainBuilder.getPlugins(
      mockServicesContainer,
      props,
      new ConnectionProviderManager(mockDefaultConnProvider, mockEffectiveConnProvider),
      null
    );

    expect(result.length).toBe(4);
    expect(result[0]).toBeInstanceOf(StaleDnsPlugin);
    expect(result[1]).toBeInstanceOf(FailoverPlugin);
    expect(result[2]).toBeInstanceOf(IamAuthenticationPlugin);
    expect(result[3]).toBeInstanceOf(DefaultPlugin);
  });

  it("preserve plugin order", async () => {
    const props = new Map();
    props.set(WrapperProperties.PLUGINS.name, "iam,staleDns,failover");
    props.set(WrapperProperties.AUTO_SORT_PLUGIN_ORDER.name, false);

    const result = await ConnectionPluginChainBuilder.getPlugins(
      mockServicesContainer,
      props,
      new ConnectionProviderManager(mockDefaultConnProvider, mockEffectiveConnProvider),
      null
    );

    expect(result.length).toBe(4);
    expect(result[0]).toBeInstanceOf(IamAuthenticationPlugin);
    expect(result[1]).toBeInstanceOf(StaleDnsPlugin);
    expect(result[2]).toBeInstanceOf(FailoverPlugin);
    expect(result[3]).toBeInstanceOf(DefaultPlugin);
  });

  it("sort plugins with stick to prior", async () => {
    const props = new Map();

    props.set(WrapperProperties.PLUGINS.name, "executeTime,connectTime,iam");

    let result = await ConnectionPluginChainBuilder.getPlugins(
      mockServicesContainer,
      props,
      new ConnectionProviderManager(mockDefaultConnProvider, mockEffectiveConnProvider),
      null
    );

    expect(result.length).toBe(4);
    expect(result[0]).toBeInstanceOf(ExecuteTimePlugin);
    expect(result[1]).toBeInstanceOf(ConnectTimePlugin);
    expect(result[2]).toBeInstanceOf(IamAuthenticationPlugin);

    // Test again to make sure the previous sort does not impact future plugin chains
    props.set(WrapperProperties.PLUGINS.name, "iam,executeTime,connectTime,failover");

    result = await ConnectionPluginChainBuilder.getPlugins(
      mockServicesContainer,
      props,
      new ConnectionProviderManager(mockDefaultConnProvider, mockEffectiveConnProvider),
      null
    );

    expect(result.length).toBe(5);
    expect(result[0]).toBeInstanceOf(FailoverPlugin);
    expect(result[1]).toBeInstanceOf(IamAuthenticationPlugin);
    expect(result[2]).toBeInstanceOf(ExecuteTimePlugin);
    expect(result[3]).toBeInstanceOf(ConnectTimePlugin);
    expect(result[4]).toBeInstanceOf(DefaultPlugin);
  });

  it("sort connection lifetime plugin first", async () => {
    const props = new Map();
    props.set(WrapperProperties.PLUGINS.name, "iam,staleDns,failover,connectionLifetime");
    props.set(WrapperProperties.CONNECTION_LIFETIME_MS.name, 300000);

    const result = await ConnectionPluginChainBuilder.getPlugins(
      mockServicesContainer,
      props,
      new ConnectionProviderManager(mockDefaultConnProvider, mockEffectiveConnProvider),
      null
    );

    expect(result.length).toBe(5);
    expect(result[0]).toBeInstanceOf(ConnectionLifetimePlugin);
    expect(result[1]).toBeInstanceOf(StaleDnsPlugin);
    expect(result[2]).toBeInstanceOf(FailoverPlugin);
    expect(result[3]).toBeInstanceOf(IamAuthenticationPlugin);
    expect(result[4]).toBeInstanceOf(DefaultPlugin);
  });

  it("connection lifetime plugin has the lowest fixed weight of every plugin", () => {
    const lifetimeWeight = ConnectionPluginChainBuilder.PLUGIN_FACTORIES.get("connectionLifetime")!.weight;
    for (const [code, info] of ConnectionPluginChainBuilder.PLUGIN_FACTORIES) {
      // Plugins weighted relative to the prior plugin take their position from the plugins list instead.
      if (code !== "connectionLifetime" && info.weight !== ConnectionPluginChainBuilder.WEIGHT_RELATIVE_TO_PRIOR_PLUGIN) {
        expect(info.weight).toBeGreaterThan(lifetimeWeight);
      }
    }
    for (const [factory, weight] of ConnectionPluginChainBuilder.PLUGIN_WEIGHTS) {
      if (
        factory !== ConnectionPluginChainBuilder.PLUGIN_FACTORIES.get("connectionLifetime")!.factory &&
        weight !== ConnectionPluginChainBuilder.WEIGHT_RELATIVE_TO_PRIOR_PLUGIN
      ) {
        expect(weight).toBeGreaterThan(lifetimeWeight);
      }
    }
  });

  it("register plugin", async () => {
    PluginManager.registerPlugin("test", TestPluginFactory);

    const props = new Map();
    props.set(WrapperProperties.PLUGINS.name, "test");

    const result = await ConnectionPluginChainBuilder.getPlugins(
      mockServicesContainer,
      props,
      new ConnectionProviderManager(mockDefaultConnProvider, mockEffectiveConnProvider),
      null
    );

    expect(result.length).toBe(2);
    expect(result[0]).toBeInstanceOf(TestPlugin);
    expect(result[1]).toBeInstanceOf(DefaultPlugin);
  });
});

class TestPluginFactory extends ConnectionPluginFactory {
  async getInstance(servicesContainer: FullServicesContainer, properties: Map<string, any>): Promise<TestPlugin> {
    return new TestPlugin(servicesContainer.pluginService, properties);
  }
}

class TestPlugin extends AbstractConnectionPlugin {
  pluginService: PluginService;
  properties: Map<string, any>;

  constructor(pluginService: PluginService, properties: Map<string, any>) {
    super();
    this.pluginService = pluginService;
    this.properties = properties;
  }

  override getSubscribedMethods(): Set<string> {
    return new Set<string>(["*"]);
  }
}
