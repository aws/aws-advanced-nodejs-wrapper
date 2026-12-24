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
import { AwsMySQLClient } from "../../mysql/lib/client";

describe("mysql client calls through the plugins", () => {
  const rows = [[{ id: 1 }], []];
  const params = [1];
  let mockPluginManager: PluginManager;
  let client: any;
  let driverCalls: any[];
  let mockPluginService: PluginServiceImpl;

  beforeEach(() => {
    driverCalls = [];
    const statement = {
      execute: async (args: any) => {
        driverCalls.push(args);
        return rows;
      }
    };
    mockPluginManager = mock(PluginManager);
    mockPluginService = mock(PluginServiceImpl);
    when(mockPluginManager.execute(anything(), anything(), anything(), anything(), anything())).thenCall((host, props, name, methodFunc) =>
      methodFunc()
    );
    client = new AwsMySQLClient({ plugins: "" });
    Object.assign(client, {
      pluginManager: instance(mockPluginManager),
      pluginService: instance(mockPluginService),
      telemetryFactory: new NullTelemetryFactory(),
      targetClient: { client: { prepare: async () => statement } }
    });
  });

  it("runs statement execute through the plugins", async () => {
    const statement = await client.prepare("SELECT ?");

    expect(await statement.execute(params)).toBe(rows);
    expect(driverCalls).toEqual([params]);
    verify(mockPluginManager.execute(anything(), anything(), "execute", anything(), params)).once();
  });

  it("bypasses the plugins once the client has moved to another connection", async () => {
    const statement = await client.prepare("SELECT ?");
    client.targetClient = { client: {} };

    expect(await statement.execute(params)).toBe(rows);
    verify(mockPluginManager.execute(anything(), anything(), "execute", anything(), anything())).never();
  });

  it("keeps the transaction open when the connection is lost during commit", async () => {
    const lost = new Error("connection lost");
    client.targetClient = { client: { commit: () => Promise.reject(lost) } };

    await expect(client.commit()).rejects.toBe(lost);
    verify(mockPluginService.updateInTransaction(anything())).never();
  });

  it("closes the transaction after a successful commit", async () => {
    client.targetClient = { client: { commit: async () => undefined } };

    await client.commit();
    verify(mockPluginService.updateInTransaction("COMMIT")).once();
  });

  it.each(["query", "execute"])("keeps the transaction open when the connection is lost during %s of a COMMIT statement", async (method) => {
    client.isConnected = true;
    client.targetClient = { client: { format: (sql: string) => sql, [method]: () => Promise.reject(new Error("connection lost")) } };

    await expect(client[method]("COMMIT")).rejects.toThrow("connection lost");
    verify(mockPluginService.updateState("COMMIT")).once();
    verify(mockPluginService.updateInTransaction(anything())).never();
  });

  it.each(["query", "execute"])("updates the transaction state after a successful %s", async (method) => {
    client.isConnected = true;
    client.targetClient = { client: { format: (sql: string) => sql, [method]: async () => rows } };

    expect(await client[method]("COMMIT")).toBe(rows);
    verify(mockPluginService.updateInTransaction("COMMIT")).once();
  });
});
