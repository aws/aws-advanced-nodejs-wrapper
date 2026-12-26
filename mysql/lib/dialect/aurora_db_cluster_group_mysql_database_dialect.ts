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

import { RdsMySQLDatabaseDialect } from "./rds_mysql_database_dialect";

/**
 * Suitable for the routing endpoints of an Aurora MySQL DB cluster group.
 *
 * The routing layer forwards each statement on a mapped database to a member cluster, so anything
 * the wrapper asks the server describes that member rather than the router. Returning no update
 * candidates keeps the endpoint on this dialect, and the host list stays the routing endpoint
 * instead of a member's instances.
 */
export class AuroraDbClusterGroupMySQLDatabaseDialect extends RdsMySQLDatabaseDialect {
  getDialectUpdateCandidates(): string[] {
    return [];
  }
}
