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

import { setFlagsFromString } from "v8";
import { runInNewContext } from "vm";
import { instance, mock } from "ts-mockito";
import { DefaultPlugin } from "../../common/lib/plugins/default_plugin";
import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { DriverConnectionProvider } from "../../common/lib/driver_connection_provider";
import { ConnectionProviderManager } from "../../common/lib/connection_provider_manager";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { PluginManager } from "../../common/lib";
import { FullServicesContainerImpl } from "../../common/lib/utils/full_services_container";
import { HostRole } from "../../common/lib/host_role";

setFlagsFromString("--expose-gc");
const gc: () => void = runInNewContext("gc");

class ReleasablePlugin extends DefaultPlugin {
  releaseCount = 0;

  releaseResources(): Promise<void> {
    this.releaseCount++;
    return Promise.resolve();
  }
}

const mockPluginService = mock(PluginServiceImpl);

function newPlugin(): ReleasablePlugin {
  return new ReleasablePlugin(instance(mockPluginService), new ConnectionProviderManager(new DriverConnectionProvider(), null));
}

async function newPluginManager(plugins: ReleasablePlugin[]): Promise<PluginManager> {
  const pluginManager = new PluginManager(
    instance(mock(FullServicesContainerImpl)),
    new Map<string, any>(),
    new ConnectionProviderManager(new DriverConnectionProvider(), null),
    new NullTelemetryFactory()
  );
  await pluginManager.init(null, plugins);
  return pluginManager;
}

async function registerDroppedPlugins(count: number): Promise<WeakRef<ReleasablePlugin>[]> {
  const refs: WeakRef<ReleasablePlugin>[] = [];
  for (let i = 0; i < count; i++) {
    const plugin = newPlugin();
    refs.push(new WeakRef(plugin));
    await newPluginManager([plugin]);
  }
  return refs;
}

async function collectGarbage(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    gc();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("pluginManagerReleaseTest", () => {
  afterEach(async () => {
    await PluginManager.releaseResources();
  });

  it("releases each live plugin once", async () => {
    const shared = newPlugin();
    const other = newPlugin();
    const first = await newPluginManager([shared]);
    const second = await newPluginManager([shared, other]);

    await PluginManager.releaseResources();

    expect(shared.releaseCount).toBe(1);
    expect(other.releaseCount).toBe(1);
    expect(PluginManager["PLUGINS"].size).toBe(0);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
  });

  it("lets the plugins of a dropped plugin manager be collected", async () => {
    const refs = await registerDroppedPlugins(100);

    await collectGarbage();

    expect(refs.filter((ref) => ref.deref() !== undefined).length).toBe(0);
    expect(PluginManager["PLUGINS"].size).toBe(0);
  });

  it("keeps and releases the plugins of a live plugin manager", async () => {
    const plugin = newPlugin();
    const pluginManager = await newPluginManager([plugin]);

    await collectGarbage();
    await PluginManager.releaseResources();

    expect(plugin.releaseCount).toBe(1);
    expect(pluginManager).toBeTruthy();
  });

  it("caches the strategy plugin chain per plugin manager until release", async () => {
    const pluginManager = await newPluginManager([newPlugin()]);

    pluginManager.acceptsStrategy(HostRole.WRITER, "random");
    expect(PluginManager["STRATEGY_PLUGIN_CHAIN_CACHE"].has(pluginManager["_plugins"])).toBe(true);

    await PluginManager.releaseResources();
    expect(PluginManager["STRATEGY_PLUGIN_CHAIN_CACHE"].has(pluginManager["_plugins"])).toBe(false);
  });
});
