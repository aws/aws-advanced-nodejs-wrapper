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

export interface AwsInternalPoolClient {
  connect(): Promise<any>;

  end(): Promise<any>;

  /**
   * Closes a client checked out by {@link connect} and removes it from the pool, instead of releasing it for reuse.
   */
  discardClient(client: any): void;

  /**
   * Sets the password that the pool uses for its new connections. Connections that are open keep their session.
   */
  setPassword(password: any): void;

  releaseResources(): Promise<void>;

  getIdleCount(): number;

  getTotalCount(): number;

  getActiveCount(): number;
}
