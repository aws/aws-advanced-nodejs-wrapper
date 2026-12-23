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

import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { IamAuthenticationPlugin } from "../../common/lib/authentication/iam_authentication_plugin";
import { AwsWrapperError, HostInfo, HostInfoBuilder, PluginManager } from "../../common/lib";
import { SimpleHostAvailabilityStrategy } from "../../common/lib/host_availability/simple_host_availability_strategy";
import { AwsClient } from "../../common/lib/aws_client";
import { WrapperProperties } from "../../common/lib/wrapper_property";
import fetch from "node-fetch";
import { anything, deepEqual, instance, mock, reset, spy, verify, when } from "ts-mockito";
import { IamAuthUtils, TokenInfo } from "../../common/lib/utils/iam_auth_utils";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { Messages } from "../../common/lib/utils/messages";
import { logger } from "../../common/logutils";
import { AwsCredentialsProviderHandler } from "../../common/lib/authentication/aws_credentials_manager";
import { AwsCredentialIdentity } from "@smithy/types/dist-types/identity/awsCredentialIdentity";

const GENERATED_TOKEN: string =
  "pg.testdb.us-east-2.rds.amazonaws.com:5432/?Action=connect&DBUser=postgresqlUser&X-Amz-Signature=signature0generated";
const GENERATED_TOKEN_MASKED: string = "pg.testdb.***rated";
const TEST_TOKEN: string = "pg.testdb.us-east-2.rds.amazonaws.com:5432/?Action=connect&DBUser=postgresqlUser&X-Amz-Signature=signature00cached";
const TEST_TOKEN_MASKED: string = "pg.testdb.***ached";
const DEFAULT_PG_PORT: number = 5432;
const DEFAULT_MYSQL_PORT: number = 3306;

const TEST_CREDENTIALS = { accessKeyId: "accessKeyId", secretAccessKey: "secretAccessKey", sessionToken: "sessionToken" };
const OTHER_CREDENTIALS = { accessKeyId: "otherAccessKeyId", secretAccessKey: "otherSecretAccessKey", sessionToken: "otherSessionToken" };

function credentialsHandler(credentials: AwsCredentialIdentity): AwsCredentialsProviderHandler {
  return { getAwsCredentialsProvider: () => () => Promise.resolve(credentials) };
}

const iamAuthUtils = new IamAuthUtils();

function cacheKey(port: number, user: string, hostname: string, region: string, credentials: AwsCredentialIdentity = TEST_CREDENTIALS): string {
  return iamAuthUtils.getCacheKeyWithIdentity(
    "iam",
    port,
    user,
    hostname,
    region,
    iamAuthUtils.identityHash(credentials.accessKeyId, credentials.secretAccessKey, credentials.sessionToken)
  );
}

const PG_CACHE_KEY = cacheKey(DEFAULT_PG_PORT, "postgresqlUser", "pg.testdb.us-east-2.rds.amazonaws.com", "us-east-2");
const MYSQL_CACHE_KEY = cacheKey(DEFAULT_MYSQL_PORT, "mysqlUser", "mysql.testdb.us-east-2.rds.amazonaws.com", "us-east-2");

const PG_HOST_INFO: HostInfo = new HostInfoBuilder({
  hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy(),
  host: "pg.testdb.us-east-2.rds.amazonaws.com"
}).build();

const PG_HOST_INFO_WITH_PORT: HostInfo = new HostInfoBuilder({
  hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy(),
  host: "pg.testdb.us-east-2.rds.amazonaws.com",
  port: 1234
}).build();

const PG_HOST_INFO_WITH_REGION: HostInfo = new HostInfoBuilder({
  hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy(),
  host: "pg.testdb.us-west-1.rds.amazonaws.com"
}).build();

const MYSQL_HOST_INFO: HostInfo = new HostInfoBuilder({
  hostAvailabilityStrategy: new SimpleHostAvailabilityStrategy(),
  host: "mysql.testdb.us-east-2.rds.amazonaws.com"
}).build();

const props = new Map<string, any>();

const mockPluginService: PluginServiceImpl = mock(PluginServiceImpl);
const mockClient: AwsClient = mock(AwsClient);

class IamAuthenticationPluginTestClass extends IamAuthenticationPlugin {
  static clearCache() {
    IamAuthenticationPlugin.tokenCache.clear();
  }

  put(key: string, token: TokenInfo) {
    IamAuthenticationPlugin.tokenCache.set(key, token);
  }
}

async function testGenerateToken(info: HostInfo, plugin: IamAuthenticationPluginTestClass) {
  await expect(
    plugin.connect(info, props, true, () => {
      return Promise.reject(new AwsWrapperError("TEST ERROR"));
    })
  ).rejects.toThrow(AwsWrapperError);

  expect(WrapperProperties.PASSWORD.get(props)).toEqual(GENERATED_TOKEN);
}

async function testToken(info: HostInfo, plugin: IamAuthenticationPlugin) {
  let calls = 0;

  await expect(
    plugin.connect(info, props, true, () => {
      calls += 1;
      throw new AwsWrapperError("TEST ERROR");
    })
  ).rejects.toThrow(AwsWrapperError);
  expect(calls).toEqual(1);
  expect(WrapperProperties.PASSWORD.get(props)).toEqual(TEST_TOKEN);
}

describe("testIamAuth", () => {
  let spyIamAuthUtils: IamAuthUtils;

  beforeEach(() => {
    PluginManager.releaseResources();
    spyIamAuthUtils = spy(new IamAuthUtils());

    props.clear();
    props.set(WrapperProperties.USER.name, "postgresqlUser");
    props.set(WrapperProperties.PASSWORD.name, "postgresqlPassword");
    props.set(WrapperProperties.PLUGINS.name, "iam");
    props.set(WrapperProperties.CUSTOM_AWS_CREDENTIAL_PROVIDER_HANDLER.name, credentialsHandler(TEST_CREDENTIALS));

    when(mockPluginService.getCurrentClient()).thenReturn(instance(mockClient));
    when(mockPluginService.getTelemetryFactory()).thenReturn(new NullTelemetryFactory());

    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(
      GENERATED_TOKEN
    );
  });

  afterEach(() => {
    IamAuthenticationPluginTestClass.clearCache();
    reset(spyIamAuthUtils);
    PluginManager.releaseResources();
  });

  it("testPostgresConnectValidTokenInCache", async () => {
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);

    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    plugin.put(PG_CACHE_KEY, new TokenInfo(TEST_TOKEN, Date.now() + 300000));
    await testToken(PG_HOST_INFO, plugin);
  });

  it("testMySqlConnectValidTokenInCache", async () => {
    props.set(WrapperProperties.USER.name, "mysqlUser");
    props.set(WrapperProperties.PASSWORD.name, "mysqlPassword");

    when(mockClient.defaultPort).thenReturn(DEFAULT_MYSQL_PORT);

    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    plugin.put(MYSQL_CACHE_KEY, new TokenInfo(TEST_TOKEN, Date.now() + 300000));

    await testToken(MYSQL_HOST_INFO, plugin);
  });

  it("testPostgresConnectWithInvalidPortFallbacksToHostPort", async () => {
    props.set(WrapperProperties.IAM_DEFAULT_PORT.name, 0);

    const cacheKeyWithNewPort: string = cacheKey(PG_HOST_INFO_WITH_PORT.port, "postgresqlUser", "pg.testdb.us-east-2.rds.amazonaws.com", "us-east-2");
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));

    plugin.put(cacheKeyWithNewPort, new TokenInfo(TEST_TOKEN, Date.now() + 300000));

    await testToken(PG_HOST_INFO_WITH_PORT, plugin);
  });

  it("testPostgresConnectWithInvalidPortAndNoHostPortFallbacksToHostPort", async () => {
    props.set(WrapperProperties.IAM_DEFAULT_PORT.name, 0);
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);

    const cacheKeyWithNewPort: string = cacheKey(DEFAULT_PG_PORT, "postgresqlUser", "pg.testdb.us-east-2.rds.amazonaws.com", "us-east-2");
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));

    plugin.put(cacheKeyWithNewPort, new TokenInfo(TEST_TOKEN, Date.now() + 300000));

    await testToken(PG_HOST_INFO, plugin);
  });

  it("testConnectExpiredTokenInCache", async () => {
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    plugin.put(PG_CACHE_KEY, new TokenInfo(TEST_TOKEN, Date.now() - 300000));

    await testGenerateToken(PG_HOST_INFO, plugin);
  });

  it("testConnectEmptyCache", async () => {
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    await testGenerateToken(PG_HOST_INFO, plugin);
  });

  it("testConnectWithSpecifiedPort", async () => {
    const cacheKeyWithSpecifiedPort: string = cacheKey(1234, "postgresqlUser", "pg.testdb.us-east-2.rds.amazonaws.com", "us-east-2");
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    plugin.put(cacheKeyWithSpecifiedPort, new TokenInfo(TEST_TOKEN, Date.now() + 300000));

    await testToken(PG_HOST_INFO_WITH_PORT, plugin);
  });

  it("testConnectWithSpecifiedIamDefaultPort", async () => {
    const iamDefaultPort: number = 9999;
    props.set(WrapperProperties.IAM_DEFAULT_PORT.name, iamDefaultPort);

    const cacheKeyWithNewPort: string = cacheKey(iamDefaultPort, "postgresqlUser", "pg.testdb.us-east-2.rds.amazonaws.com", "us-east-2");
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    plugin.put(cacheKeyWithNewPort, new TokenInfo(TEST_TOKEN, Date.now() + 300000));

    await testToken(PG_HOST_INFO_WITH_PORT, plugin);
  });

  it("testConnectWithSpecifiedRegion", async () => {
    props.set(WrapperProperties.IAM_REGION.name, "us-west-1");
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);

    const cacheKeyWithNewRegion: string = cacheKey(DEFAULT_PG_PORT, "postgresqlUser", "pg.testdb.us-west-1.rds.amazonaws.com", "us-west-1");
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    plugin.put(cacheKeyWithNewRegion, new TokenInfo(TEST_TOKEN, Date.now() + 300000));

    await testToken(PG_HOST_INFO_WITH_REGION, plugin);
  });

  it("testTokenIsRedactedInLogs", async () => {
    // The token is a presigned URL carrying an access key id, a session token and a signature, and it logs in as the
    // database user until it expires, so a log line may only ever carry its masked form. Verifying the exact masked
    // message also proves the unmasked one was not logged in its place.
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);
    const spyLogger = spy(logger);

    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));
    await testGenerateToken(PG_HOST_INFO, plugin); // generates a new token
    plugin.put(PG_CACHE_KEY, new TokenInfo(TEST_TOKEN, Date.now() + 300000));
    await testToken(PG_HOST_INFO, plugin); // reuses the cached token

    verify(spyLogger.debug(Messages.get("AuthenticationToken.generatedNewToken", GENERATED_TOKEN_MASKED))).once();
    verify(spyLogger.debug(Messages.get("AuthenticationToken.useCachedToken", TEST_TOKEN_MASKED))).once();
  });

  it("testCachedTokenNotUsedForOtherCredentials", async () => {
    when(mockClient.defaultPort).thenReturn(DEFAULT_PG_PORT);
    const plugin = new IamAuthenticationPluginTestClass(instance(mockPluginService), instance(spyIamAuthUtils));

    // A token cached for one set of credentials, reached with the same host, port, user and region but
    // different credentials: a token is only accepted for the credentials it was generated for, so this
    // connection generates its own instead of taking the cached one.
    plugin.put(PG_CACHE_KEY, new TokenInfo(TEST_TOKEN, Date.now() + 300000));
    props.set(WrapperProperties.CUSTOM_AWS_CREDENTIAL_PROVIDER_HANDLER.name, credentialsHandler(OTHER_CREDENTIALS));

    await testGenerateToken(PG_HOST_INFO, plugin);

    // The credentials that built the key are the ones the token is signed with.
    verify(
      spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), deepEqual(OTHER_CREDENTIALS), anything())
    ).once();
  });

  it("testAwsSupportedRegionsUrlExists", async () => {
    const res = await fetch("https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.RegionsAndAvailabilityZones.html");
    expect(res.status).toEqual(200);
  });
});

describe("testMaskToken", () => {
  it("testKeepsPrefixAndSuffix", () => {
    expect(TokenInfo.maskToken("0123456789abcdefghij98765")).toEqual("0123456789***98765");
  });

  it("testReplacesTokenShorterThanTheMask", () => {
    expect(TokenInfo.maskToken("0123456789abcde")).toEqual("***");
    expect(TokenInfo.maskToken("")).toEqual("***");
  });
});
