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

export class DatabaseDialectCodes {
  static readonly GLOBAL_AURORA_MYSQL: string = "global-aurora-mysql";
  static readonly AURORA_MYSQL: string = "aurora-mysql";
  static readonly RDS_MYSQL: string = "rds-mysql";
  static readonly MYSQL: string = "mysql";
  // https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/databaseclustergroups-connection-management.html
  static readonly AURORA_DB_CLUSTER_GROUP_MYSQL: string = "aurora-db-cluster-group-mysql";
  // https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html
  static readonly RDS_MULTI_AZ_MYSQL: string = "rds-multi-az-mysql";
  static readonly GLOBAL_AURORA_PG: string = "global-aurora-pg";
  static readonly AURORA_PG: string = "aurora-pg";
  static readonly RDS_PG: string = "rds-pg";
  // https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html
  static readonly RDS_MULTI_AZ_PG: string = "rds-multi-az-pg";
  static readonly PG: string = "pg";
  // https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/databaseclustergroups-connection-management.html
  static readonly AURORA_DB_CLUSTER_GROUP_PG: string = "aurora-db-cluster-group-pg";
  static readonly CUSTOM: string = "custom";
}
