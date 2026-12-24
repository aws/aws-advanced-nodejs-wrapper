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

import { anything, instance, mock, verify, when } from "ts-mockito";
import { HostInfo, HostInfoBuilder } from "../../common/lib";
import { ClientWrapper } from "../../common/lib/client_wrapper";
import { SimpleHostAvailabilityStrategy } from "../../common/lib/host_availability/simple_host_availability_strategy";
import { PartialPluginService } from "../../common/lib/partial_plugin_service";
import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { BlueGreenPhase } from "../../common/lib/plugins/bluegreen/blue_green_phase";
import { BlueGreenPlugin, BlueGreenProviderSupplier } from "../../common/lib/plugins/bluegreen/blue_green_plugin";
import { BlueGreenRole } from "../../common/lib/plugins/bluegreen/blue_green_role";
import { BlueGreenStatus } from "../../common/lib/plugins/bluegreen/blue_green_status";
import { BlueGreenStatusProvider } from "../../common/lib/plugins/bluegreen/blue_green_status_provider";
import { ConnectRouting } from "../../common/lib/plugins/bluegreen/routing/connect_routing";
import { SubstituteConnectRouting } from "../../common/lib/plugins/bluegreen/routing/substitute_connect_routing";
import { SuspendConnectRouting } from "../../common/lib/plugins/bluegreen/routing/suspend_connect_routing";
import { SuspendExecuteRouting } from "../../common/lib/plugins/bluegreen/routing/suspend_execute_routing";
import { BatchingEventPublisher } from "../../common/lib/utils/events/batching_event_publisher";
import { FullServicesContainer } from "../../common/lib/utils/full_services_container";
import { StorageServiceImpl } from "../../common/lib/utils/storage/storage_service";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { sleep } from "../../common/lib/utils/utils";
import { WrapperProperties } from "../../common/lib/wrapper_property";

const bgdId = "bgd-plugin-test";
const greenIp = "10.0.0.2";

function hostFor(host: string): HostInfo {
  return new HostInfoBuilder({ hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy() }).withHost(host).withPort(3306).build();
}

const blueHost = hostFor("my-instance.abc123.us-east-1.rds.amazonaws.com");
const roleByHost = new Map([[blueHost.host, BlueGreenRole.SOURCE]]);

function statusOf(phase: BlueGreenPhase, connectRouting: ConnectRouting[]): BlueGreenStatus {
  const executeRouting = phase === BlueGreenPhase.IN_PROGRESS ? [new SuspendExecuteRouting(null, BlueGreenRole.SOURCE, bgdId)] : [];
  return new BlueGreenStatus(bgdId, phase, connectRouting, executeRouting, roleByHost, new Map());
}

const inProgress = statusOf(BlueGreenPhase.IN_PROGRESS, [new SuspendConnectRouting(null, BlueGreenRole.SOURCE, bgdId)]);
const post = statusOf(BlueGreenPhase.POST, [new SubstituteConnectRouting(null, BlueGreenRole.SOURCE, hostFor(greenIp), [blueHost], null)]);

describe("blue/green plugin", () => {
  const blueClient = {} as ClientWrapper;
  const greenClient = {} as ClientWrapper;
  const props = new Map<string, any>([[WrapperProperties.BGD_ID.name, bgdId]]);
  let mockPluginService: PluginServiceImpl;
  let plugin: BlueGreenPlugin;
  let status: BlueGreenStatus;
  let targetCalls: number;

  const openBlue = async () => {
    targetCalls++;
    return blueClient;
  };

  beforeEach(() => {
    status = inProgress;
    targetCalls = 0;
    mockPluginService = mock(PluginServiceImpl);
    when(mockPluginService.getStatus(anything(), bgdId as any)).thenCall(() => status);
    when(mockPluginService.getTelemetryFactory()).thenReturn(new NullTelemetryFactory());
    when(mockPluginService.getCurrentHostInfo()).thenReturn(blueHost);
    when(mockPluginService.getHostInfoBuilder()).thenCall(
      () => new HostInfoBuilder({ hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy() })
    );
    when(mockPluginService.connect(anything(), anything())).thenResolve(greenClient);
    when(mockPluginService.forceConnect(anything(), anything())).thenResolve(greenClient);

    const container = { pluginService: instance(mockPluginService) } as unknown as FullServicesContainer;
    const supplier: BlueGreenProviderSupplier = { create: () => instance(mock(BlueGreenStatusProvider)) };
    plugin = new BlueGreenPlugin(container, props, supplier);
  });

  it.each(["connect", "forceConnect", "query", "execute", "prepare"])("subscribes to %s", (methodName) => {
    expect(plugin.getSubscribedMethods().has(methodName)).toBe(true);
  });

  it("holds execute until the switchover is no longer in progress", async () => {
    const result = plugin.execute("execute", async () => ++targetCalls, []);
    await sleep(150);
    expect(targetCalls).toBe(0);

    status = post;
    expect(await result).toBe(1);
  });

  it("holds forceConnect to blue, then force connects to green", async () => {
    const result = plugin.forceConnect(blueHost, props, true, openBlue);
    await sleep(150);
    verify(mockPluginService.forceConnect(anything(), anything())).never();

    status = post;
    expect(await result).toBe(greenClient);
    expect(targetCalls).toBe(0);
    verify(mockPluginService.forceConnect(anything(), anything())).once();
    verify(mockPluginService.connect(anything(), anything())).never();
  });

  it("holds connect to blue, then connects to green", async () => {
    const result = plugin.connect(blueHost, props, false, openBlue);
    await sleep(150);
    status = post;

    expect(await result).toBe(greenClient);
    expect(targetCalls).toBe(0);
    verify(mockPluginService.connect(anything(), anything())).once();
    verify(mockPluginService.forceConnect(anything(), anything())).never();
  });

  it("does not route the status monitoring connections", async () => {
    const monitoringProps = new Map<string, any>([...props, [BlueGreenStatusProvider.SKIP_ROUTING_PROPERTY, true]]);

    expect(await plugin.forceConnect(blueHost, monitoringProps, true, openBlue)).toBe(blueClient);
    expect(targetCalls).toBe(1);
  });
});

describe("blue/green status in monitors", () => {
  it("reads the status that another plugin service stored", () => {
    const storageService = new StorageServiceImpl(instance(mock(BatchingEventPublisher)));
    const writer: PluginServiceImpl = Object.assign(Object.create(PluginServiceImpl.prototype), { storageService });
    const reader: PartialPluginService = Object.assign(Object.create(PartialPluginService.prototype), { storageService });

    expect(reader.getStatus(BlueGreenStatus, bgdId)).toBeNull();
    writer.setStatus(BlueGreenStatus, inProgress, bgdId);
    expect(reader.getStatus(BlueGreenStatus, bgdId)).toBe(inProgress);
  });
});
