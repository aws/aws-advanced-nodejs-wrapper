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

import { AwsPgInternalPoolClient } from "../../pg/lib/icp/pg_internal_pool_client";
import { AwsMysqlInternalPoolClient } from "../../mysql/lib/icp/mysql_internal_pool_client";

// The pools create their connections lazily, so these tests open no connection.
describe("internal pool client password", () => {
  it("pg pool uses the new password for its new clients", async () => {
    const pool = new AwsPgInternalPoolClient({ host: "localhost", user: "user", password: "token1" });

    pool.setPassword("token2");

    expect(pool.targetPool.options.password).toBe("token2");
    await pool.end();
  });

  it("mysql2 pool uses the new password for its new connections", async () => {
    const pool = new AwsMysqlInternalPoolClient({ host: "localhost", user: "user", password: "token1" });

    pool.setPassword("token2");

    expect(pool.targetPool.pool.config.connectionConfig.password).toBe("token2");
    await pool.end();
  });
});
