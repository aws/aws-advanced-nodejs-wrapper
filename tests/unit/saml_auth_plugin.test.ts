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

import { HostInfo, HostRole } from "../../common/lib";
import { FederatedAuthPlugin } from "../../common/lib/plugins/federated_auth/federated_auth_plugin";
import { OktaAuthPlugin } from "../../common/lib/plugins/federated_auth/okta_auth_plugin";
import { BaseSamlAuthPlugin } from "../../common/lib/plugins/federated_auth/saml_auth_plugin";
import { PluginServiceImpl } from "../../common/lib/plugin_service";
import { IamAuthUtils, TokenInfo } from "../../common/lib/utils/iam_auth_utils";
import { WrapperProperties } from "../../common/lib/wrapper_property";
import { anything, instance, mock, reset, spy, verify, when } from "ts-mockito";
import { CredentialsProviderFactory } from "../../common/lib/plugins/federated_auth/credentials_provider_factory";
import { DatabaseDialect } from "../../common/lib/database_dialect/database_dialect";
import { NullTelemetryFactory } from "../../common/lib/utils/telemetry/null_telemetry_factory";
import { PgClientWrapper } from "../../common/lib/pg_client_wrapper";
import { Messages } from "../../common/lib/utils/messages";
import { logger } from "../../common/logutils";
import { SamlUtils } from "../../common/lib/utils/saml_utils";

const testToken = "pg.testdb.us-east-2.rds.amazonaws.com:5432/?Action=connect&DBUser=iamUser&X-Amz-Signature=testsignature";
const testTokenMasked = "pg.testdb.***ature";
const defaultPort = 5432;
const dbUser = "iamUser";
const expirationFiveMinutes = 5 * 60 * 1000;

const host = "pg.testdb.us-east-2.rds.amazonaws.com";
const iamHost = "pg-123.testdb.us-east-2.rds.amazonaws.com";
const testTokenInfo = new TokenInfo(testToken, Date.now() + expirationFiveMinutes);
const hostInfo = new HostInfo(host, defaultPort, HostRole.WRITER);

const mockDialect = mock<DatabaseDialect>();
const mockDialectInstance = instance(mockDialect);
const mockPluginService = mock(PluginServiceImpl);
const mockCredentialsProviderFactory = mock<CredentialsProviderFactory>();
const mockClientWrapper = mock(PgClientWrapper);
const testCredentials = {
  accessKeyId: "foo",
  secretAccessKey: "bar",
  sessionToken: "baz"
};
const mockConnectFunc = () => Promise.resolve(instance(mockClientWrapper));
const iamAuthUtils = new IamAuthUtils();

// The key the plugin builds for these properties, with the identity components the plugin itself derives.
function cacheKeyFor(
  plugin: BaseSamlAuthPlugin,
  scope: string,
  props: Map<string, any>,
  port: number = defaultPort,
  hostname: string = host,
  region: string = "us-east-2"
): string {
  const propsWithFallback = new Map(props);
  SamlUtils.checkIdpCredentialsWithFallback(propsWithFallback);
  return iamAuthUtils.getCacheKeyWithIdentity(
    scope,
    port,
    WrapperProperties.DB_USER.get(props),
    hostname,
    region,
    ...plugin["getIdentityComponents"](propsWithFallback)
  );
}

describe.each([
  { pluginName: "federatedAuth", PluginClass: FederatedAuthPlugin },
  { pluginName: "okta", PluginClass: OktaAuthPlugin }
])("$pluginName plugin tests", ({ pluginName, PluginClass }) => {
  let plugin: FederatedAuthPlugin | OktaAuthPlugin;
  let spyIamAuthUtils: IamAuthUtils;
  let props: Map<string, any>;

  beforeEach(() => {
    spyIamAuthUtils = spy(new IamAuthUtils());

    when(mockPluginService.getDialect()).thenReturn(mockDialectInstance);
    when(mockPluginService.getTelemetryFactory()).thenReturn(new NullTelemetryFactory());
    when(mockDialect.getDefaultPort()).thenReturn(defaultPort);
    when(mockCredentialsProviderFactory.getAwsCredentialsProvider(anything(), anything(), anything())).thenResolve(testCredentials);

    props = new Map<string, any>();
    WrapperProperties.PLUGINS.set(props, pluginName);
    WrapperProperties.DB_USER.set(props, dbUser);

    plugin = new PluginClass(instance(mockPluginService), instance(mockCredentialsProviderFactory), instance(spyIamAuthUtils));
  });

  afterEach(() => {
    BaseSamlAuthPlugin.clearCache();
    reset(spyIamAuthUtils);
  });

  it("testCachedToken", async () => {
    const pgCacheKey = cacheKeyFor(plugin, pluginName, props);

    BaseSamlAuthPlugin["tokenCache"].set(pgCacheKey, testTokenInfo);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.USER.get(props)).toBe(dbUser);
    expect(WrapperProperties.PASSWORD.get(props)).toBe(testToken);
  });

  it("testExpiredCachedToken", async () => {
    const key = cacheKeyFor(plugin, pluginName, props);
    const expiredToken = "expiredToken";
    const expiredTokenInfo = new TokenInfo(expiredToken, Date.now() - 300000);

    BaseSamlAuthPlugin["tokenCache"].set(key, expiredTokenInfo);

    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(testToken);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.USER.get(props)).toBe(dbUser);
    expect(WrapperProperties.PASSWORD.get(props)).toBe(testToken);
  });

  it("testNoCachedToken", async () => {
    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(testToken);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.USER.get(props)).toBe(dbUser);
    expect(WrapperProperties.PASSWORD.get(props)).toBe(testToken);
  });

  it("testSpecifiedIamHostPortRegion", async () => {
    const expectedHost = "pg.testdb.us-west-2.rds.amazonaws.com";
    const expectedPort = 9876;
    const expectedRegion = "us-west-2";

    WrapperProperties.IAM_HOST.set(props, expectedHost);
    WrapperProperties.IAM_DEFAULT_PORT.set(props, expectedPort);
    WrapperProperties.IAM_REGION.set(props, expectedRegion);

    const key = cacheKeyFor(plugin, pluginName, props, expectedPort, expectedHost, expectedRegion);
    BaseSamlAuthPlugin["tokenCache"].set(key, testTokenInfo);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.USER.get(props)).toBe(dbUser);
    expect(WrapperProperties.PASSWORD.get(props)).toBe(testToken);
  });

  it("testIdpCredentialsFallback", async () => {
    const expectedUser = "expectedUser";
    const expectedPassword = "expectedPassword";
    WrapperProperties.USER.set(props, expectedUser);
    WrapperProperties.PASSWORD.set(props, expectedPassword);

    const key = cacheKeyFor(plugin, pluginName, props);
    BaseSamlAuthPlugin["tokenCache"].set(key, testTokenInfo);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.USER.get(props)).toBe(dbUser);
    expect(WrapperProperties.PASSWORD.get(props)).toBe(testToken);
    expect(WrapperProperties.IDP_USERNAME.get(props)).toBe(expectedUser);
    expect(WrapperProperties.IDP_PASSWORD.get(props)).toBe(expectedPassword);
  });

  it("testTokenIsRedactedInLogs", async () => {
    const spyLogger = spy(logger);
    WrapperProperties.IDP_USERNAME.set(props, "idpUser");
    WrapperProperties.IDP_PASSWORD.set(props, "idpPassword");
    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(testToken);

    await plugin.connect(hostInfo, props, true, mockConnectFunc); // generates a new token
    await plugin.connect(hostInfo, props, true, mockConnectFunc); // reuses the cached token

    verify(spyLogger.debug(Messages.get("AuthenticationToken.generatedNewToken", testTokenMasked))).once();
    verify(spyLogger.debug(Messages.get("AuthenticationToken.useCachedToken", testTokenMasked))).once();
  });

  it("testCachedTokenNotUsedForOtherIdpUser", async () => {
    // A token cached for one federated user, reached with the same host, port, database user and region but a
    // different federated user: a token is only accepted for the identity it was generated for.
    WrapperProperties.IDP_USERNAME.set(props, "otherIdpUser");
    BaseSamlAuthPlugin["tokenCache"].set(cacheKeyFor(plugin, pluginName, props), testTokenInfo);
    WrapperProperties.IDP_USERNAME.set(props, "idpUser");

    const newToken = "newToken";
    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(newToken);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.PASSWORD.get(props)).toBe(newToken);
  });

  it("testUsingIamHost", async () => {
    WrapperProperties.IAM_HOST.set(props, iamHost);

    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(testToken);

    await plugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.USER.get(props)).toBe(dbUser);
    expect(WrapperProperties.PASSWORD.get(props)).toBe(testToken);
    verify(spyIamAuthUtils.generateAuthenticationToken(iamHost, anything(), anything(), anything(), anything(), anything())).once();
  });
});

describe("plugins sharing the token cache", () => {
  it("testCachedTokenNotUsedByAnotherPlugin", async () => {
    const spyIamAuthUtils = spy(new IamAuthUtils());
    when(mockPluginService.getDialect()).thenReturn(mockDialectInstance);
    when(mockPluginService.getTelemetryFactory()).thenReturn(new NullTelemetryFactory());
    when(mockDialect.getDefaultPort()).thenReturn(defaultPort);
    when(mockCredentialsProviderFactory.getAwsCredentialsProvider(anything(), anything(), anything())).thenResolve(testCredentials);

    const props = new Map<string, any>();
    WrapperProperties.DB_USER.set(props, dbUser);

    const federatedAuthPlugin = new FederatedAuthPlugin(
      instance(mockPluginService),
      instance(mockCredentialsProviderFactory),
      instance(spyIamAuthUtils)
    );
    const oktaPlugin = new OktaAuthPlugin(instance(mockPluginService), instance(mockCredentialsProviderFactory), instance(spyIamAuthUtils));

    // Both plugins keep their entries in the one cache, and each entry belongs to the plugin that generated it.
    BaseSamlAuthPlugin["tokenCache"].set(cacheKeyFor(federatedAuthPlugin, "federatedAuth", props), testTokenInfo);

    const oktaToken = "oktaToken";
    when(spyIamAuthUtils.generateAuthenticationToken(anything(), anything(), anything(), anything(), anything(), anything())).thenResolve(oktaToken);

    await oktaPlugin.connect(hostInfo, props, true, mockConnectFunc);

    expect(WrapperProperties.PASSWORD.get(props)).toBe(oktaToken);

    BaseSamlAuthPlugin.clearCache();
    reset(spyIamAuthUtils);
  });
});
