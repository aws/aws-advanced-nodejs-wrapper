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

import { maskProperties } from "../../common/lib/utils/utils";
import { WrapperProperties } from "../../common/lib/wrapper_property";

describe("maskProperties", () => {
  it("masks the password", () => {
    const props = new Map<string, any>([[WrapperProperties.PASSWORD.name, "secret"]]);

    const masked = maskProperties(props);

    expect(masked.get(WrapperProperties.PASSWORD.name)).toBe("***");
    // The caller's map is left alone.
    expect(props.get(WrapperProperties.PASSWORD.name)).toBe("secret");
  });

  it("masks the federated auth password", () => {
    // The failover handlers log the initial connection properties, and the IdP
    // password is the federated user's password, so it must be masked too.
    const props = new Map<string, any>([[WrapperProperties.IDP_PASSWORD.name, "idpSecret"]]);

    const masked = maskProperties(props);

    expect(masked.get(WrapperProperties.IDP_PASSWORD.name)).toBe("***");
  });

  it("leaves properties that are not secret alone", () => {
    const props = new Map<string, any>([
      [WrapperProperties.USER.name, "user"],
      [WrapperProperties.IDP_USERNAME.name, "idpUser"],
      [WrapperProperties.PORT.name, 3306]
    ]);

    const masked = maskProperties(props);

    expect(masked.get(WrapperProperties.USER.name)).toBe("user");
    expect(masked.get(WrapperProperties.IDP_USERNAME.name)).toBe("idpUser");
    expect(masked.get(WrapperProperties.PORT.name)).toBe(3306);
  });
});
