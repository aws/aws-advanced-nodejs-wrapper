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

import { instance, mock, when } from "ts-mockito";
import { HostInfo, HostInfoBuilder } from "../../common/lib";
import { SimpleHostAvailabilityStrategy } from "../../common/lib/host_availability/simple_host_availability_strategy";
import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { BlueGreenInterimStatus } from "../../common/lib/plugins/bluegreen/blue_green_interim_status";
import { BlueGreenIntervalRate } from "../../common/lib/plugins/bluegreen/blue_green_interval_rate";
import { BlueGreenPhase } from "../../common/lib/plugins/bluegreen/blue_green_phase";
import { BlueGreenRole } from "../../common/lib/plugins/bluegreen/blue_green_role";
import { BlueGreenStatusMonitor } from "../../common/lib/plugins/bluegreen/blue_green_status_monitor";
import { FullServicesContainer } from "../../common/lib/utils/full_services_container";
import { sleep } from "../../common/lib/utils/utils";

const host = new HostInfoBuilder({ hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy() }).withHost("my-instance").build();

class TestStatusMonitor extends BlueGreenStatusMonitor {
  phase = BlueGreenPhase.CREATED;

  protected async openConnection() {}

  protected async closeConnection() {}

  protected async collectStatus() {
    this.currentPhase = this.phase;
  }

  protected async getIpAddress() {
    return "10.0.0.1";
  }
}

describe("blue/green status monitoring loop", () => {
  let published: BlueGreenInterimStatus[];
  let monitor: TestStatusMonitor;

  function startMonitor(forceRefresh: () => Promise<HostInfo[]>) {
    published = [];
    const mockPluginService = mock(PluginServiceImpl);
    when(mockPluginService.getDialect()).thenReturn({ isBlueGreenStatusAvailable: () => {}, getBlueGreenStatus: () => {} } as any);
    monitor = new TestStatusMonitor(
      BlueGreenRole.SOURCE,
      "bgd",
      host,
      { pluginService: instance(mockPluginService) } as unknown as FullServicesContainer,
      new Map(),
      new Map([
        [BlueGreenIntervalRate.BASELINE, 10n],
        [BlueGreenIntervalRate.HIGH, 10n]
      ]),
      { onBlueGreenStatusChanged: (role, status) => published.push(status) }
    );
    (monitor as any).hostListProvider = { forceRefresh };
  }

  afterEach(() => monitor.setStop(true));

  it("waits for the starting topology before the first status", async () => {
    let finishRefresh: (hosts: HostInfo[]) => void;
    startMonitor(() => new Promise((resolve) => (finishRefresh = resolve)));
    await sleep(50);
    expect(published).toHaveLength(0);

    finishRefresh([host]);
    await sleep(50);
    expect(published[0].startTopology).toEqual([host]);
    expect(published[0].startIpAddressesByHostMap.get(host.host)).toBe("10.0.0.1");
  });

  it("publishes a new phase while a topology refresh is still running", async () => {
    let refreshes = 0;
    startMonitor(() => (++refreshes === 1 ? Promise.resolve([host]) : new Promise(() => {})));
    await sleep(50);

    monitor.phase = BlueGreenPhase.IN_PROGRESS;
    await sleep(100);

    expect(published.at(-1).blueGreenPhase).toBe(BlueGreenPhase.IN_PROGRESS);
    expect(refreshes).toBe(2);
  });

  it("keeps monitoring after a topology refresh fails", async () => {
    let refreshes = 0;
    startMonitor(() => (++refreshes === 2 ? Promise.reject(new Error("refresh failed")) : Promise.resolve([host])));
    await sleep(150);

    expect(refreshes).toBeGreaterThan(2);
  });
});
