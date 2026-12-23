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

import { AbstractConnectionPlugin } from "../../abstract_connection_plugin";
import { PluginService } from "../../plugin_service";
import { RdsUtils } from "../../utils/rds_utils";
import { HostInfo } from "../../host_info";
import { IamAuthUtils, TokenInfo } from "../../utils/iam_auth_utils";
import { WrapperProperties } from "../../wrapper_property";
import { logger } from "../../../logutils";
import { AwsWrapperError } from "../../utils/errors";
import { Messages } from "../../utils/messages";
import { CredentialsProviderFactory } from "./credentials_provider_factory";
import { SamlUtils } from "../../utils/saml_utils";
import { ClientWrapper } from "../../client_wrapper";
import { TelemetryCounter } from "../../utils/telemetry/telemetry_counter";
import { RegionUtils } from "../../utils/region_utils";
import { RdsUrlType } from "../../utils/rds_url_type";
import { GlobalDbRegionUtils } from "../../utils/global_db_region_utils";
import { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@smithy/types/dist-types/identity/awsCredentialIdentity";

export class BaseSamlAuthPlugin extends AbstractConnectionPlugin {
  protected static readonly tokenCache = new Map<string, TokenInfo>();
  protected rdsUtils: RdsUtils = new RdsUtils();
  protected pluginService: PluginService;
  private static readonly subscribedMethods = new Set<string>(["connect", "forceConnect"]);
  protected readonly credentialsProviderFactory: CredentialsProviderFactory;
  protected readonly fetchTokenCounter: TelemetryCounter;
  protected regionUtils: RegionUtils;
  protected readonly tokenCacheInstance: Map<string, TokenInfo>;
  protected readonly cacheKeyScope: string;

  private readonly iamAuthUtils: IamAuthUtils;

  public getSubscribedMethods(): Set<string> {
    return BaseSamlAuthPlugin.subscribedMethods;
  }

  protected constructor(
    pluginService: PluginService,
    credentialsProviderFactory: CredentialsProviderFactory,
    telemetryCounterName: string,
    cacheKeyScope: string,
    iamAuthUtils: IamAuthUtils = new IamAuthUtils()
  ) {
    super();
    this.cacheKeyScope = cacheKeyScope;
    this.credentialsProviderFactory = credentialsProviderFactory;
    this.pluginService = pluginService;
    this.fetchTokenCounter = this.pluginService.getTelemetryFactory().createCounter(telemetryCounterName);
    this.tokenCacheInstance = BaseSamlAuthPlugin.tokenCache;
    this.iamAuthUtils = iamAuthUtils;
  }

  connect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    return this.connectInternal(hostInfo, props, connectFunc);
  }

  forceConnect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    forceConnectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    return this.connectInternal(hostInfo, props, forceConnectFunc);
  }

  async connectInternal(hostInfo: HostInfo, props: Map<string, any>, connectFunc: () => Promise<ClientWrapper>): Promise<ClientWrapper> {
    SamlUtils.checkIdpCredentialsWithFallback(props);

    const host = this.iamAuthUtils.getIamHost(props, hostInfo);
    const port = this.iamAuthUtils.getIamPort(props, hostInfo, this.pluginService.getDialect().getDefaultPort());

    const type: RdsUrlType = this.rdsUtils.identifyRdsType(host.host);

    let credentialsProvider: AwsCredentialIdentity | AwsCredentialIdentityProvider | undefined = undefined;
    if (type === RdsUrlType.RDS_GLOBAL_WRITER_CLUSTER) {
      credentialsProvider = await this.credentialsProviderFactory.getAwsCredentialsProvider(hostInfo.host, null, props);
    }

    this.regionUtils = type == RdsUrlType.RDS_GLOBAL_WRITER_CLUSTER ? new GlobalDbRegionUtils(credentialsProvider) : new RegionUtils();
    const region: string | null = await this.regionUtils.getRegion(WrapperProperties.IAM_REGION.name, host, props);

    if (!region) {
      throw new AwsWrapperError(Messages.get("SamlAuthPlugin.unableToDetermineRegion", WrapperProperties.IAM_REGION.name));
    }

    const cacheKey = this.iamAuthUtils.getCacheKeyWithIdentity(
      this.cacheKeyScope,
      port,
      WrapperProperties.DB_USER.get(props),
      host.host,
      region,
      ...this.getIdentityComponents(props)
    );
    const tokenInfo = this.tokenCacheInstance.get(cacheKey);

    const isCachedToken: boolean = tokenInfo !== undefined && !tokenInfo.isExpired();

    if (isCachedToken && tokenInfo) {
      logger.debug(Messages.get("AuthenticationToken.useCachedToken", TokenInfo.maskToken(tokenInfo.token)));
      WrapperProperties.PASSWORD.set(props, tokenInfo.token);
    } else {
      await this.updateAuthenticationToken(hostInfo, props, region, cacheKey, host.host, credentialsProvider);
    }
    WrapperProperties.USER.set(props, WrapperProperties.DB_USER.get(props));
    this.pluginService.updateConfigWithProperties(props);

    try {
      return await connectFunc();
    } catch (e: any) {
      if (!this.pluginService.isLoginError(e as Error) || !isCachedToken) {
        throw e;
      }
      try {
        await this.updateAuthenticationToken(hostInfo, props, region, cacheKey, host.host, credentialsProvider);
        return await connectFunc();
      } catch (e: any) {
        throw new AwsWrapperError(Messages.get("SamlAuthPlugin.unhandledError", e.message));
      }
    }
  }

  /**
   * The properties that select the identity the token is generated for. They are read from the properties
   * rather than from resolved credentials because resolving them repeats the whole identity provider sign-in,
   * which the cached token exists to avoid. The password is hashed so the key carries no part of it.
   */
  protected getIdentityComponents(props: Map<string, any>): (string | number | null | undefined)[] {
    return [
      WrapperProperties.IDP_ENDPOINT.get(props),
      WrapperProperties.IDP_PORT.get(props),
      WrapperProperties.APP_ID.get(props),
      WrapperProperties.IDP_USERNAME.get(props),
      this.iamAuthUtils.identityHash(WrapperProperties.IDP_PASSWORD.get(props)),
      WrapperProperties.IAM_ROLE_ARN.get(props),
      WrapperProperties.IAM_IDP_ARN.get(props)
    ];
  }

  public async updateAuthenticationToken(
    hostInfo: HostInfo,
    props: Map<string, any>,
    region: string,
    cacheKey: string,
    iamHost: string,
    credentials?: AwsCredentialIdentity | AwsCredentialIdentityProvider
  ): Promise<void> {
    const tokenExpirationSec = WrapperProperties.IAM_TOKEN_EXPIRATION.get(props);
    if (tokenExpirationSec < 0) {
      throw new AwsWrapperError(Messages.get("AuthenticationToken.tokenExpirationLessThanZero"));
    }
    const tokenExpiry: number = Date.now() + tokenExpirationSec * 1000;
    const port = this.iamAuthUtils.getIamPort(props, hostInfo, this.pluginService.getDialect().getDefaultPort());

    this.fetchTokenCounter.inc();

    const token = await this.iamAuthUtils.generateAuthenticationToken(
      iamHost,
      port,
      region,
      WrapperProperties.DB_USER.get(props),
      credentials ?? (await this.credentialsProviderFactory.getAwsCredentialsProvider(hostInfo.host, region, props)),
      this.pluginService
    );

    logger.debug(Messages.get("AuthenticationToken.generatedNewToken", TokenInfo.maskToken(token)));
    WrapperProperties.PASSWORD.set(props, token);
    this.pluginService.updateConfigWithProperties(props);
    this.tokenCacheInstance.set(cacheKey, new TokenInfo(token, tokenExpiry));
  }

  static clearCache(): void {
    BaseSamlAuthPlugin.tokenCache.clear();
  }
}
