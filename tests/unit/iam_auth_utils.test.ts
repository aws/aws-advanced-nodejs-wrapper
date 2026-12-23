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

import { IamAuthUtils } from "../../common/lib/utils/iam_auth_utils";

const iamAuthUtils = new IamAuthUtils();

describe("testIamAuthUtils", () => {
  it("testCacheKeyComponentsAreEscaped", () => {
    expect(iamAuthUtils.getCacheKeyWithIdentity("iam", 5432, "a:b", "host", "us-east-2")).not.toEqual(
      iamAuthUtils.getCacheKeyWithIdentity("iam", 5432, "a", "b:host", "us-east-2")
    );
  });

  it("testIdentityHashCoversEveryPart", () => {
    const hash = iamAuthUtils.identityHash("accessKeyId", "secretAccessKey", "sessionToken");

    expect(hash).not.toEqual(iamAuthUtils.identityHash("accessKeyId", "otherSecretAccessKey", "sessionToken"));
    expect(hash).not.toEqual(iamAuthUtils.identityHash("accessKeyId", "secretAccessKey", "otherSessionToken"));
    expect(hash).toEqual(iamAuthUtils.identityHash("accessKeyId", "secretAccessKey", "sessionToken"));
  });

  it("testIdentityHashWithoutPartsIsTheSharedSentinel", () => {
    expect(iamAuthUtils.identityHash(undefined, null, "")).toEqual("none");
    expect(iamAuthUtils.identityHash("accessKeyId", null, null)).not.toEqual("none");
  });
});
