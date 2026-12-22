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

import { PluginService } from "../plugin_service";
import { Messages } from "../utils/messages";
import { logger } from "../../logutils";
import { AwsWrapperError } from "../utils/errors";
import { HostInfo } from "../host_info";
import { AwsCredentialsManager } from "./aws_credentials_manager";
import { AbstractConnectionPlugin } from "../abstract_connection_plugin";
import { WrapperProperties } from "../wrapper_property";
import { IamAuthUtils, TokenInfo } from "../utils/iam_auth_utils";
import { ClientWrapper } from "../client_wrapper";
import { RegionUtils } from "../utils/region_utils";
import { CanReleaseResources } from "../can_release_resources";
import { RdsUrlType } from "../utils/rds_url_type";
import { RdsUtils } from "../utils/rds_utils";
import { GlobalDbRegionUtils } from "../utils/global_db_region_utils";

export class IamAuthenticationPlugin extends AbstractConnectionPlugin implements CanReleaseResources {
  private static readonly SUBSCRIBED_METHODS = new Set<string>(["connect", "forceConnect"]);
  private static readonly CACHE_KEY_SCOPE = "iam";
  protected static readonly tokenCache = new Map<string, TokenInfo>();
  private readonly telemetryFactory;
  private readonly fetchTokenCounter;
  private readonly pluginService: PluginService;
  private readonly rdsUtils: RdsUtils = new RdsUtils();
  protected regionUtils: RegionUtils;
  protected readonly iamAuthUtils: IamAuthUtils;

  constructor(pluginService: PluginService, iamAuthUtils: IamAuthUtils = new IamAuthUtils()) {
    super();
    this.pluginService = pluginService;
    this.telemetryFactory = this.pluginService.getTelemetryFactory();
    this.fetchTokenCounter = this.telemetryFactory.createCounter("iam.fetchTokenCount");
    this.iamAuthUtils = iamAuthUtils;
  }

  getSubscribedMethods(): Set<string> {
    return IamAuthenticationPlugin.SUBSCRIBED_METHODS;
  }

  connect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    return this.connectInternal(hostInfo, props, isInitialConnection, connectFunc);
  }

  forceConnect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    forceConnectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    return this.connectInternal(hostInfo, props, isInitialConnection, forceConnectFunc);
  }

  private async connectInternal(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    const user = WrapperProperties.USER.get(props);
    if (!user) {
      throw new AwsWrapperError(`${WrapperProperties.USER.name} is null or empty`);
    }

    const host = this.iamAuthUtils.getIamHost(props, hostInfo);
    const port = this.iamAuthUtils.getIamPort(props, hostInfo, this.pluginService.getCurrentClient().defaultPort);

    const type: RdsUrlType = this.rdsUtils.identifyRdsType(host.host);
    this.regionUtils = type == RdsUrlType.RDS_GLOBAL_WRITER_CLUSTER ? new GlobalDbRegionUtils() : new RegionUtils();
    const region: string | null = await this.regionUtils.getRegion(WrapperProperties.IAM_REGION.name, host, props);

    if (!region) {
      throw new AwsWrapperError(Messages.get("SamlAuthPlugin.unableToDetermineRegion", WrapperProperties.IAM_REGION.name));
    }

    const tokenExpirationSec = WrapperProperties.IAM_TOKEN_EXPIRATION.get(props);
    if (tokenExpirationSec < 0) {
      throw new AwsWrapperError(Messages.get("AuthenticationToken.tokenExpirationLessThanZero"));
    }
    const credentialsProvider = AwsCredentialsManager.getProvider(hostInfo, props);
    const credentials = await this.iamAuthUtils.resolveCredentials(credentialsProvider);
    const cacheKey: string = this.iamAuthUtils.getCacheKeyWithIdentity(
      IamAuthenticationPlugin.CACHE_KEY_SCOPE,
      port,
      user,
      host.host,
      region,
      this.iamAuthUtils.identityHash(credentials?.accessKeyId, credentials?.secretAccessKey, credentials?.sessionToken)
    );

    const tokenInfo = IamAuthenticationPlugin.tokenCache.get(cacheKey);
    const isCachedToken: boolean = tokenInfo !== undefined && !tokenInfo.isExpired();

    if (isCachedToken && tokenInfo) {
      logger.debug(Messages.get("AuthenticationToken.useCachedToken", TokenInfo.maskToken(tokenInfo.token)));
      WrapperProperties.PASSWORD.set(props, tokenInfo.token);
    } else {
      const tokenExpiry: number = Date.now() + tokenExpirationSec * 1000;
      const token = await this.iamAuthUtils.generateAuthenticationToken(
        host.host,
        port,
        region,
        user,
        credentials ?? credentialsProvider,
        this.pluginService
      );
      this.fetchTokenCounter.inc();
      logger.debug(Messages.get("AuthenticationToken.generatedNewToken", TokenInfo.maskToken(token)));
      WrapperProperties.PASSWORD.set(props, token);
      IamAuthenticationPlugin.tokenCache.set(cacheKey, new TokenInfo(token, tokenExpiry));
    }
    this.pluginService.updateConfigWithProperties(props);

    try {
      return await connectFunc();
    } catch (e) {
      logger.debug(Messages.get("Authentication.connectError", (e as Error).message));
      if (!this.pluginService.isLoginError(e as Error) || !isCachedToken) {
        throw e;
      }

      // Login unsuccessful with cached token
      // Try to generate a new token and try to connect again

      const tokenExpiry: number = Date.now() + tokenExpirationSec * 1000;
      const token = await this.iamAuthUtils.generateAuthenticationToken(
        host.host,
        port,
        region,
        user,
        credentials ?? credentialsProvider,
        this.pluginService
      );
      this.fetchTokenCounter.inc();
      logger.debug(Messages.get("AuthenticationToken.generatedNewToken", TokenInfo.maskToken(token)));
      WrapperProperties.PASSWORD.set(props, token);
      IamAuthenticationPlugin.tokenCache.set(cacheKey, new TokenInfo(token, tokenExpiry));
      return connectFunc();
    }
  }

  releaseResources(): Promise<void> {
    IamAuthenticationPlugin.tokenCache.clear();
    return;
  }
}
