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
import { HostInfo } from "../../host_info";
import { ClientWrapper } from "../../client_wrapper";
import { PluginService } from "../../plugin_service";
import { BlueGreenStatusProvider } from "./blue_green_status_provider";
import { BlueGreenStatus } from "./blue_green_status";
import { WrapperProperties } from "../../wrapper_property";
import { getTimeInNanos } from "../../utils/utils";
import { ConnectRouting } from "./routing/connect_routing";
import { IamAuthenticationPlugin } from "../../authentication/iam_authentication_plugin";
import { BlueGreenRole } from "./blue_green_role";
import { ExecuteRouting, RoutingResultHolder } from "./routing/execute_routing";
import { CanReleaseResources } from "../../can_release_resources";
import { FullServicesContainer } from "../../utils/full_services_container";
import { SubscribedMethodHelper } from "../../utils/subscribed_method_helper";

export interface BlueGreenProviderSupplier {
  create(servicesContainer: FullServicesContainer, props: Map<string, any>, bgdId: string): BlueGreenStatusProvider;
}

export class BlueGreenPlugin extends AbstractConnectionPlugin implements CanReleaseResources {
  private static readonly SUBSCRIBED_METHODS: Set<string> = new Set(SubscribedMethodHelper.NETWORK_BOUND_METHODS);

  private static readonly CLOSED_METHOD_NAMES: Set<string> = new Set(["end", "abort"]);
  protected readonly pluginService: PluginService;
  protected readonly servicesContainer: FullServicesContainer;
  protected readonly properties: Map<string, any>;
  protected bgProviderSupplier: BlueGreenProviderSupplier;
  protected bgStatus: BlueGreenStatus = null;

  protected bgdId: string = null;
  protected isIamInUse: boolean = false;

  protected startTimeNano: bigint = BigInt(0);
  protected endTimeNano: bigint = BigInt(0);
  private static provider: Map<string, BlueGreenStatusProvider> = new Map();

  constructor(servicesContainer: FullServicesContainer, properties: Map<string, any>, bgProviderSupplier: BlueGreenProviderSupplier = null) {
    super();
    if (!bgProviderSupplier) {
      bgProviderSupplier = {
        create: (servicesContainer: FullServicesContainer, props: Map<string, any>, bgdId: string): BlueGreenStatusProvider => {
          return new BlueGreenStatusProvider(servicesContainer, props, bgdId);
        }
      };
    }

    this.properties = properties;
    this.servicesContainer = servicesContainer;
    this.pluginService = servicesContainer.pluginService;
    this.bgProviderSupplier = bgProviderSupplier;
    this.bgdId = WrapperProperties.BGD_ID.get(this.properties).trim().toLowerCase();
  }

  getSubscribedMethods(): Set<string> {
    return BlueGreenPlugin.SUBSCRIBED_METHODS;
  }

  connect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    return this.connectInternal(hostInfo, props, isInitialConnection, connectFunc, false);
  }

  /**
   * Routes connections opened by failover and by the monitors. These never start the status provider, which needs the
   * dialect of the user's own connection.
   */
  forceConnect(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    forceConnectFunc: () => Promise<ClientWrapper>
  ): Promise<ClientWrapper> {
    if (props.has(BlueGreenStatusProvider.SKIP_ROUTING_PROPERTY)) {
      return forceConnectFunc();
    }
    return this.connectInternal(hostInfo, props, false, forceConnectFunc, true);
  }

  private async connectInternal(
    hostInfo: HostInfo,
    props: Map<string, any>,
    isInitialConnection: boolean,
    connectFunc: () => Promise<ClientWrapper>,
    useForceConnect: boolean
  ): Promise<ClientWrapper> {
    this.resetRoutingTimeNano();

    try {
      this.bgStatus = this.pluginService.getStatus(BlueGreenStatus, this.bgdId);

      if (!this.bgStatus) {
        return this.regularOpenConnection(connectFunc, isInitialConnection);
      }

      if (isInitialConnection) {
        this.isIamInUse = this.pluginService.isPluginInUse(IamAuthenticationPlugin);
      }

      const hostRole: BlueGreenRole = this.bgStatus.getRole(hostInfo);

      if (!hostRole) {
        // Connection to a host that isn't participating in BG switchover.
        return this.regularOpenConnection(connectFunc, isInitialConnection);
      }

      let client: ClientWrapper | null = null;
      let routing: ConnectRouting | undefined = this.bgStatus.connectRouting.filter((routing: ConnectRouting) =>
        routing.isMatch(hostInfo, hostRole)
      )[0];

      if (!routing) {
        return this.regularOpenConnection(connectFunc, isInitialConnection);
      }

      this.startTimeNano = getTimeInNanos();
      while (routing && !client) {
        client = await routing.apply(this, hostInfo, props, isInitialConnection, connectFunc, this.pluginService, useForceConnect);
        if (client) {
          break;
        }
        this.bgStatus = this.pluginService.getStatus<BlueGreenStatus>(BlueGreenStatus, this.bgdId);
        if (!this.bgStatus) {
          this.endTimeNano = getTimeInNanos();
          return this.regularOpenConnection(connectFunc, isInitialConnection);
        }
        routing = this.bgStatus.connectRouting.filter((routing: ConnectRouting) => routing.isMatch(hostInfo, hostRole))[0];
      }

      this.endTimeNano = getTimeInNanos();
      if (!client) {
        client = await connectFunc();
      }

      if (isInitialConnection) {
        // Provider should be initialized after connection is open and a dialect is properly identified.
        this.initProvider();
      }

      return client;
    } finally {
      if (this.startTimeNano > 0 && this.endTimeNano === BigInt(0)) {
        this.endTimeNano = getTimeInNanos();
      }
    }
  }

  async execute<T>(methodName: string, methodFunc: () => Promise<T>, methodArgs: any[]): Promise<T> {
    this.resetRoutingTimeNano();

    try {
      this.initProvider();

      if (BlueGreenPlugin.CLOSED_METHOD_NAMES.has(methodName)) {
        return await methodFunc();
      }

      this.bgStatus = this.pluginService.getStatus<BlueGreenStatus>(BlueGreenStatus, this.bgdId);

      if (!this.bgStatus) {
        this.endTimeNano = getTimeInNanos();
        return await methodFunc();
      }

      const currentHostInfo: HostInfo = this.pluginService.getCurrentHostInfo();
      const hostRole: BlueGreenRole = this.bgStatus.getRole(currentHostInfo);

      if (!hostRole) {
        // Connection to a host that isn't participating in BG switchover.
        return await methodFunc();
      }

      let result: RoutingResultHolder<T> | null = null;
      let routing: ExecuteRouting | undefined = this.bgStatus.executeRouting.filter((routing: ExecuteRouting) =>
        routing.isMatch(currentHostInfo, hostRole)
      )[0];

      if (!routing) {
        return await methodFunc();
      }

      this.startTimeNano = getTimeInNanos();

      while (routing && (!result || !result.isPresent())) {
        result = await routing.apply(this, methodName, methodFunc, methodArgs, this.properties, this.pluginService);
        if (!result?.isPresent()) {
          this.bgStatus = this.pluginService.getStatus<BlueGreenStatus>(BlueGreenStatus, this.bgdId);
          if (!this.bgStatus) {
            this.endTimeNano = getTimeInNanos();
            return await methodFunc();
          }
          routing = this.bgStatus.executeRouting.filter((routing: ExecuteRouting) => routing.isMatch(currentHostInfo, hostRole))[0];
        }
      }

      this.endTimeNano = getTimeInNanos();

      if (result?.isPresent()) {
        return result.get();
      }

      return await methodFunc();
    } finally {
      if (this.startTimeNano > 0 && this.endTimeNano === BigInt(0)) {
        this.endTimeNano = getTimeInNanos();
      }
    }
  }

  protected async regularOpenConnection(connectFunc: () => Promise<ClientWrapper>, isInitialConnection: boolean): Promise<ClientWrapper> {
    const client: ClientWrapper = await connectFunc();
    if (isInitialConnection) {
      // Provider should be initialized after connection is open and a dialect is properly identified.
      this.initProvider();
    }

    return client;
  }

  private initProvider() {
    const provider = BlueGreenPlugin.provider.get(this.bgdId);
    if (!provider) {
      const provider = this.bgProviderSupplier.create(this.servicesContainer, this.properties, this.bgdId);
      BlueGreenPlugin.provider.set(this.bgdId, provider);
    }
  }

  public getHoldTimeNano(): bigint {
    return this.startTimeNano === BigInt(0)
      ? BigInt(0)
      : this.endTimeNano === BigInt(0)
        ? getTimeInNanos() - this.startTimeNano
        : this.endTimeNano - this.startTimeNano;
  }

  private resetRoutingTimeNano() {
    this.startTimeNano = BigInt(0);
    this.endTimeNano = BigInt(0);
  }

  releaseResources(): Promise<void> {
    const provider: BlueGreenStatusProvider = BlueGreenPlugin.provider.get(this.bgdId);
    provider.clearResources();
    return Promise.resolve();
  }
}
