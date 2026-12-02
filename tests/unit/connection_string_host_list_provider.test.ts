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

import { anything, instance, mock, when } from "ts-mockito";
import { ConnectionStringHostListProvider } from "../../common/lib/host_list_provider/connection_string_host_list_provider";
import { HostListProviderService } from "../../common/lib/host_list_provider_service";
import { DatabaseDialect } from "../../common/lib/database_dialect/database_dialect";
import { ConnectionUrlParser } from "../../common/lib/utils/connection_url_parser";
import { ClientWrapper } from "../../common/lib/client_wrapper";
import { AwsWrapperError } from "../../common/lib/utils/errors";

const mockHostListProviderService = mock<HostListProviderService>();
const mockDialect = mock<DatabaseDialect>();
const mockConnectionUrlParser = mock(ConnectionUrlParser);
const mockClientWrapper = mock<ClientWrapper>();

describe("connection string host list provider test", () => {
  it("identify connection returns null when the host alias query fails", async () => {
    when(mockHostListProviderService.getConnectionUrlParser()).thenReturn(instance(mockConnectionUrlParser));
    when(mockHostListProviderService.getDialect()).thenReturn(instance(mockDialect));
    when(mockDialect.getHostAliasAndParseResults(anything())).thenReject(new AwsWrapperError("Unable to fetch host alias"));
    when(mockClientWrapper.client).thenReturn({});

    const provider = new ConnectionStringHostListProvider(new Map<string, any>(), "host", 5432, instance(mockHostListProviderService));

    expect(await provider.identifyConnection(instance(mockClientWrapper))).toBeNull();
  });
});
