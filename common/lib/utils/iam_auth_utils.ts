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

import { logger } from "../../logutils";
import { HostInfo } from "../host_info";
import { WrapperProperties } from "../wrapper_property";
import { Messages } from "./messages";
import { Signer } from "@aws-sdk/rds-signer";
import { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@smithy/types/dist-types/identity/awsCredentialIdentity";
import { PluginService } from "../plugin_service";
import { TelemetryTraceLevel } from "./telemetry/telemetry_trace_level";
import { HostInfoBuilder } from "../host_info_builder";
import { createHmac, randomBytes } from "crypto";

export class IamAuthUtils {
  private static readonly TELEMETRY_FETCH_TOKEN = "fetch IAM token";
  // Cache keys only have to be stable within one process, so the key is generated per process.
  private static readonly IDENTITY_HMAC_KEY = randomBytes(32);
  private static readonly NO_IDENTITY = "none";

  public getIamHost(props: Map<string, any>, hostInfo: HostInfo): HostInfo {
    const iamHost: string | null = WrapperProperties.IAM_HOST.get(props);

    return iamHost
      ? new HostInfoBuilder({ hostAvailabilityStrategy: hostInfo.hostAvailabilityStrategy }).copyFrom(hostInfo).withHost(iamHost).build()
      : hostInfo;
  }

  public getIamPort(props: Map<string, any>, hostInfo: HostInfo, defaultPort: number): number {
    const port = WrapperProperties.IAM_DEFAULT_PORT.get(props);
    if (port) {
      if (isNaN(port) || port <= 0) {
        logger.debug(Messages.get("Authentication.invalidPort", isNaN(port) ? "-1" : String(port)));
      } else {
        return port;
      }
    }

    if (hostInfo.isPortSpecified()) {
      return hostInfo.port;
    } else {
      return defaultPort;
    }
  }

  /**
   * @deprecated The key carries no signing identity, so a token cached under it can be served to a connection
   * that signs with different credentials, which the token was never generated for. Use
   * {@link getCacheKeyWithIdentity} instead.
   */
  public getCacheKey(port: number, user?: string, hostname?: string, region?: string): string {
    return `${region}:${hostname}:${port}:${user}`;
  }

  /**
   * Builds a token cache key. The scope names the plugin the entry belongs to, so plugins sharing one cache
   * never read each other's entries, and the identity components keep a token to the identity it was
   * generated for. Every component is escaped, so two different component lists cannot produce one key.
   */
  public getCacheKeyWithIdentity(
    scope: string,
    port: number,
    user?: string,
    hostname?: string,
    region?: string,
    ...identity: (string | number | null | undefined)[]
  ): string {
    return [scope, region, hostname, port, user, ...identity].map((component) => IamAuthUtils.escapeComponent(component)).join(":");
  }

  private static escapeComponent(component: string | number | null | undefined): string {
    return String(component ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/:/g, "\\:");
  }

  /**
   * Hashes the parts that identify who a token is generated for, so the cache key carries no part of them.
   * A secret part must be included by the caller: an access key id is not secret on its own, so a caller
   * holding the right key id with a wrong secret would otherwise match an entry it cannot sign for.
   */
  public identityHash(...parts: (string | number | null | undefined)[]): string {
    if (parts.every((part) => part === null || part === undefined || part === "")) {
      // Nothing distinguishes such callers from each other, and what they produce is signed with nobody's
      // credentials, so they share one entry rather than failing.
      return IamAuthUtils.NO_IDENTITY;
    }

    return createHmac("sha256", IamAuthUtils.IDENTITY_HMAC_KEY)
      .update(parts.map((part) => (part === null || part === undefined ? "" : String(part))).join("\0"))
      .digest("base64");
  }

  /**
   * Resolves credentials up front so the same credentials build the cache key and sign the token, and a token
   * is never cached under the key of an identity other than the one that generated it.
   */
  public async resolveCredentials(credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider): Promise<AwsCredentialIdentity | undefined> {
    try {
      return typeof credentials === "function" ? await credentials() : credentials;
    } catch (e: any) {
      // Without credentials there is no identity to tell this connection apart; signing reports the failure.
      logger.debug(Messages.get("Authentication.unresolvedCredentials", e.message));
      return undefined;
    }
  }

  public async generateAuthenticationToken(
    hostname: string,
    port: number,
    region: string,
    user: string,
    credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider,
    pluginService: PluginService
  ): Promise<string> {
    const telemetryFactory = pluginService.getTelemetryFactory();
    const telemetryContext = telemetryFactory.openTelemetryContext(IamAuthUtils.TELEMETRY_FETCH_TOKEN, TelemetryTraceLevel.NESTED);
    return await telemetryContext.start(async () => {
      const signer = new Signer({
        hostname: hostname,
        port: port,
        region: region,
        credentials: credentials,
        username: user
      });

      return signer.getAuthToken();
    });
  }
}

export class TokenInfo {
  private static readonly MASK_PREFIX_LENGTH = 10;
  private static readonly MASK_SUFFIX_LENGTH = 5;

  readonly token: string;
  readonly expiration: number;

  constructor(token: string, expiration: number) {
    this.token = token;
    this.expiration = expiration;
  }

  isExpired(): boolean {
    return Date.now() > this.expiration;
  }

  /**
   * Returns a form of the token that is safe to log: the first 10 and last 5 characters, enough to tell one token from
   * the next.
   */
  static maskToken(token: string): string {
    return token == null || token.length <= TokenInfo.MASK_PREFIX_LENGTH + TokenInfo.MASK_SUFFIX_LENGTH
      ? "***"
      : `${token.slice(0, TokenInfo.MASK_PREFIX_LENGTH)}***${token.slice(-TokenInfo.MASK_SUFFIX_LENGTH)}`;
  }
}
