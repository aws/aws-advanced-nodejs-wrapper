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
import { PluginManager } from "../../common/lib";
import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { AwsPgClient } from "../../pg/lib/client";

describe("pg client transaction state", () => {
  let mockPluginService: PluginServiceImpl;
  let client: any;

  beforeEach(() => {
    const mockPluginManager = mock(PluginManager);
    mockPluginService = mock(PluginServiceImpl);
    when(mockPluginManager.execute(anything(), anything(), anything(), anything(), anything())).thenCall((host, props, name, methodFunc) =>
      methodFunc()
    );
    client = new AwsPgClient({ plugins: "" });
    Object.assign(client, {
      pluginManager: instance(mockPluginManager),
      pluginService: instance(mockPluginService),
      telemetryFactory: new NullTelemetryFactory()
    });
  });

  it("keeps the transaction open when the connection is lost during COMMIT", async () => {
    client.targetClient = { query: () => Promise.reject(new Error("connection lost")) };

    await expect(client.query("COMMIT")).rejects.toThrow("connection lost");
    verify(mockPluginService.updateInTransaction(anything())).never();
  });

  it("updates the transaction state after a successful query", async () => {
    const result = { rows: [] as any[] };
    client.targetClient = { query: async () => result };

    expect(await client.query("COMMIT")).toBe(result);
    verify(mockPluginService.updateInTransaction("COMMIT")).once();
  });
});
