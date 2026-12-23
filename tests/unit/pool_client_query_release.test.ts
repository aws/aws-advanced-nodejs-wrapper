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

import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { AwsWrapperError, FailoverSuccessError } from "../../common/lib/utils/errors";
import { AwsPgClient, AwsPgPoolClient } from "../../pg/lib";
import { AwsMySQLClient, AwsMySQLPoolClient } from "../../mysql/lib";

// The pooled connection that a pool client's query() takes from the pool inherits connect, query and end
// from the same base class as the regular client.
const drivers = [
  { name: "pg", base: Object.getPrototypeOf(AwsPgClient.prototype), pool: () => new AwsPgPoolClient({}) },
  { name: "mysql2", base: Object.getPrototypeOf(AwsMySQLClient.prototype), pool: () => new AwsMySQLPoolClient({}) }
];

describe.each(drivers)("$name pool client query", ({ base, pool }) => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ["a failover", new FailoverSuccessError("failover")],
    ["another error", new AwsWrapperError("test")]
  ])("releases the pooled connection after %s", async (_, error) => {
    jest.spyOn(base, "connect").mockResolvedValue(undefined as never);
    jest.spyOn(base, "query").mockRejectedValue(error as never);
    const end = jest.spyOn(base, "end").mockResolvedValue(undefined as never);

    await expect(pool().query("select 1")).rejects.toBe(error);

    // The caller cannot reach this connection, so query() must give it back to the pool.
    expect(end).toHaveBeenCalledTimes(1);
  });
});
