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

export class StatusCacheItem<T> {
  readonly status: T;

  constructor(status: T) {
    this.status = status;
  }

  /** Returns the storage key for a status, so every plugin service reads and writes the same entry. */
  static getKey(clazz: any, key: string | null): string {
    return `${!key ? "" : key.trim().toLowerCase()}::${clazz.toString()}`;
  }
}
