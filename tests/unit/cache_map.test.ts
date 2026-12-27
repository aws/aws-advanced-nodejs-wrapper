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

import { CacheMap } from "../../common/lib/utils/cache_map";

describe("CacheMap.get", () => {
  it.each([42, 0, false, ""])("caches the default %p with a numeric expiration", (value) => {
    const cache = new CacheMap<string, unknown>();
    expect(cache.get("key")).toBeNull();
    expect(cache.get("key", value, 60_000_000_000)).toBe(value);
    expect(cache.get("key", "replacement", 60_000_000_000)).toBe(value);
    expect(cache.get("key")).toBe(value);
  });
});
