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

import { ConnectionPlugin } from "./connection_plugin";
import { HostInfo } from "./host_info";
import { ConnectionPluginChainBuilder } from "./connection_plugin_chain_builder";
import { AwsWrapperError } from "./utils/errors";
import { Messages } from "./utils/messages";
import { HostListProviderService } from "./host_list_provider_service";
import { HostChangeOptions } from "./host_change_options";
import { OldConnectionSuggestionAction } from "./old_connection_suggestion_action";
import { HostRole } from "./host_role";
import { ClientWrapper } from "./client_wrapper";
import { CanReleaseResources } from "./can_release_resources";
import { ConnectionProviderManager } from "./connection_provider_manager";
import { TelemetryFactory } from "./utils/telemetry/telemetry_factory";
import { TelemetryTraceLevel } from "./utils/telemetry/telemetry_trace_level";
import { ConnectionProvider } from "./connection_provider";
import { ConnectionPluginFactory } from "./plugin_factory";
import { ConfigurationProfile } from "./profile/configuration_profile";
import { FullServicesContainer } from "./utils/full_services_container";
import { CoreServicesContainer } from "./utils/core_services_container";

type PluginFunc<T> = (plugin: ConnectionPlugin, targetFunc: () => Promise<T>) => Promise<T>;

class PluginChain<T> {
  private readonly targetFunc: () => Promise<T>;
  private chain?: (pluginFunc: PluginFunc<T>, targetFunc: () => Promise<T>, pluginToSkip: ConnectionPlugin | null) => Promise<T>;

  constructor(targetFunc: () => Promise<T>) {
    this.targetFunc = targetFunc;
  }

  addToHead(plugin: ConnectionPlugin, pluginToSkip: ConnectionPlugin | null) {
    if (this.chain === undefined) {
      this.chain = (pluginFunc, targetFunc, pluginToSkip) => pluginFunc(plugin, targetFunc);
    } else {
      const pipelineSoFar = this.chain;
      // @ts-ignore
      if (plugin !== pluginToSkip) {
        this.chain = (pluginFunc, targetFunc, pluginToSkip) => {
          return pluginFunc(plugin, () => pipelineSoFar(pluginFunc, targetFunc, pluginToSkip));
        };
      }
    }
    return this;
  }

  execute(pluginFunc: PluginFunc<T>, pluginToSkip: ConnectionPlugin | null): Promise<T> {
    if (this.chain === undefined) {
      throw new AwsWrapperError(Messages.get("PluginManager.pipelineNone"));
    }
    return this.chain(pluginFunc, this.targetFunc, pluginToSkip);
  }
}

export class PluginManager {
  // Keyed by the plugin array of each client. A WeakMap lets the entry go when the client is collected.
  private static STRATEGY_PLUGIN_CHAIN_CACHE = new WeakMap<ConnectionPlugin[], Set<ConnectionPlugin>>();
  private static readonly ALL_METHODS: string = "*";
  private static readonly CONNECT_METHOD = "connect";
  private static readonly FORCE_CONNECT_METHOD = "forceConnect";
  private static readonly NOTIFY_HOST_LIST_CHANGED_METHOD: string = "notifyHostListChanged";
  private static readonly NOTIFY_CONNECTION_CHANGED_METHOD: string = "notifyConnectionChanged";
  private static readonly ACCEPTS_STRATEGY_METHOD: string = "acceptsStrategy";
  private static readonly GET_HOST_INFO_BY_STRATEGY_METHOD: string = "getHostInfoByStrategy";
  // Weak references, so that the plugins of an ended client can be collected. releaseResources() reaches only the
  // plugins that are still reachable, so a plugin must free its per-client resources when its client ends.
  private static PLUGINS: Set<WeakRef<ConnectionPlugin>> = new Set();
  private static readonly PLUGIN_FINALIZER = new FinalizationRegistry<WeakRef<ConnectionPlugin>>((ref) => {
    PluginManager.PLUGINS.delete(ref);
  });
  private readonly props: Map<string, any>;
  private _plugins: ConnectionPlugin[] = [];
  private readonly connectionProviderManager: ConnectionProviderManager;
  private fullServicesContainer: FullServicesContainer;
  protected telemetryFactory: TelemetryFactory;

  constructor(
    fullServicesContainer: FullServicesContainer,
    props: Map<string, any>,
    connectionProviderManager: ConnectionProviderManager,
    telemetryFactory: TelemetryFactory
  ) {
    this.fullServicesContainer = fullServicesContainer;
    this.connectionProviderManager = connectionProviderManager;
    this.props = props;
    this.telemetryFactory = telemetryFactory;
  }

  async init(configurationProfile?: ConfigurationProfile | null): Promise<void>;
  async init(configurationProfile: ConfigurationProfile | null, plugins: ConnectionPlugin[]): Promise<void>;
  async init(configurationProfile: ConfigurationProfile | null, plugins?: ConnectionPlugin[]) {
    if (plugins) {
      this._plugins = plugins;
    } else {
      this._plugins = await ConnectionPluginChainBuilder.getPlugins(
        this.fullServicesContainer,
        this.props,
        this.connectionProviderManager,
        configurationProfile
      );
    }
    for (const plugin of this._plugins) {
      const ref = new WeakRef(plugin);
      PluginManager.PLUGINS.add(ref);
      PluginManager.PLUGIN_FINALIZER.register(plugin, ref, ref);
    }
  }

  runMethodFuncWithTelemetry<T>(methodFunc: () => Promise<T>, name: string): Promise<T> {
    const context = this.telemetryFactory.openTelemetryContext(name, TelemetryTraceLevel.NESTED);
    return context.start(() => {
      return methodFunc();
    });
  }

  async execute<T>(hostInfo: HostInfo | null, props: Map<string, any>, methodName: string, methodFunc: () => Promise<T>, options: any): Promise<T> {
    if (hostInfo == null) {
      throw new AwsWrapperError(Messages.get("HostInfo.noHostParameter"));
    }

    const telemetryContext = this.telemetryFactory.openTelemetryContext(methodName, TelemetryTraceLevel.NESTED);
    const currentClient: ClientWrapper = this.fullServicesContainer.pluginService.getCurrentClient().targetClient;
    this.fullServicesContainer.pluginService.attachNoOpErrorListener(currentClient);
    try {
      return await telemetryContext.start(() => {
        return this.executeWithSubscribedPlugins(
          hostInfo,
          props,
          methodName,
          (plugin, nextPluginFunc) => this.runMethodFuncWithTelemetry(() => plugin.execute(methodName, nextPluginFunc, options), plugin.name),
          methodFunc,
          null
        );
      });
    } finally {
      this.fullServicesContainer.pluginService.attachErrorListener(currentClient);
    }
  }

  async connect(hostInfo: HostInfo | null, props: Map<string, any>, isInitialConnection: boolean): Promise<ClientWrapper>;
  async connect(
    hostInfo: HostInfo | null,
    props: Map<string, any>,
    isInitialConnection: boolean,
    pluginToSkip: ConnectionPlugin | null
  ): Promise<ClientWrapper>;
  async connect(
    hostInfo: HostInfo | null,
    props: Map<string, any>,
    isInitialConnection: boolean,
    pluginToSkip?: ConnectionPlugin | null
  ): Promise<ClientWrapper> {
    if (hostInfo == null) {
      throw new AwsWrapperError(Messages.get("HostInfo.noHostParameter"));
    }

    const telemetryContext = this.telemetryFactory.openTelemetryContext(PluginManager.CONNECT_METHOD, TelemetryTraceLevel.NESTED);
    return await telemetryContext.start(() => {
      return this.executeWithSubscribedPlugins<ClientWrapper>(
        hostInfo,
        props,
        PluginManager.CONNECT_METHOD,
        (plugin, nextPluginFunc) =>
          this.runMethodFuncWithTelemetry(() => plugin.connect(hostInfo, props, isInitialConnection, nextPluginFunc), plugin.name),
        async () => {
          throw new AwsWrapperError("Shouldn't be called.");
        },
        pluginToSkip
      );
    });
  }

  async forceConnect(hostInfo: HostInfo | null, props: Map<string, any>, isInitialConnection: boolean): Promise<ClientWrapper>;
  async forceConnect(
    hostInfo: HostInfo | null,
    props: Map<string, any>,
    isInitialConnection: boolean,
    pluginToSkip: ConnectionPlugin | null
  ): Promise<ClientWrapper>;
  async forceConnect(
    hostInfo: HostInfo | null,
    props: Map<string, any>,
    isInitialConnection: boolean,
    pluginToSkip?: ConnectionPlugin | null
  ): Promise<ClientWrapper> {
    if (hostInfo == null) {
      throw new AwsWrapperError(Messages.get("HostInfo.noHostParameter"));
    }

    const telemetryContext = this.telemetryFactory.openTelemetryContext(PluginManager.FORCE_CONNECT_METHOD, TelemetryTraceLevel.NESTED);
    return await telemetryContext.start(() => {
      return this.executeWithSubscribedPlugins<ClientWrapper>(
        hostInfo,
        props,
        PluginManager.FORCE_CONNECT_METHOD,
        (plugin, nextPluginFunc) =>
          this.runMethodFuncWithTelemetry(() => plugin.forceConnect(hostInfo, props, isInitialConnection, nextPluginFunc), plugin.name),
        async () => {
          throw new AwsWrapperError("Shouldn't be called.");
        },
        pluginToSkip
      );
    });
  }

  executeWithSubscribedPlugins<T>(
    hostInfo: HostInfo,
    props: Map<string, any>,
    methodName: string,
    pluginFunc: PluginFunc<T>,
    methodFunc: () => Promise<T>,
    pluginToSkip: ConnectionPlugin | null
  ): Promise<T> {
    const chain = this.makeExecutePipeline(hostInfo, props, methodName, methodFunc, pluginToSkip);
    return chain.execute(pluginFunc, pluginToSkip);
  }

  makeExecutePipeline<T>(
    hostInfo: HostInfo,
    props: Map<string, any>,
    name: string,
    methodFunc: () => Promise<T>,
    pluginToSkip: ConnectionPlugin | null
  ): PluginChain<T> {
    const chain = new PluginChain(methodFunc);

    for (let i = this._plugins.length - 1; i >= 0; i--) {
      const p = this._plugins[i];
      if (p.getSubscribedMethods().has("*") || p.getSubscribedMethods().has(name)) {
        chain.addToHead(p, pluginToSkip);
      }
    }

    return chain;
  }

  async initHostProvider(hostInfo: HostInfo, props: Map<string, any>, hostListProviderService: HostListProviderService): Promise<void> {
    const telemetryContext = this.telemetryFactory.openTelemetryContext("initHostProvider", TelemetryTraceLevel.NESTED);
    return await telemetryContext.start(async () => {
      return await this.executeWithSubscribedPlugins(
        hostInfo,
        props,
        "initHostProvider",
        (plugin, nextPluginFunc) =>
          this.runMethodFuncWithTelemetry(
            () => Promise.resolve(plugin.initHostProvider(hostInfo, props, hostListProviderService, nextPluginFunc)),
            plugin.name
          ),
        () => {
          throw new AwsWrapperError("Shouldn't be called");
        },
        null
      );
    });
  }

  protected async notifySubscribedPlugins(
    methodName: string,
    pluginFunc: PluginFunc<void>,
    skipNotificationForThisPlugin: ConnectionPlugin | null
  ): Promise<void> {
    if (pluginFunc === null) {
      throw new AwsWrapperError("pluginFunc not found.");
    }
    for (const plugin of this._plugins) {
      if (plugin === skipNotificationForThisPlugin) {
        continue;
      }
      if (plugin.getSubscribedMethods().has(PluginManager.ALL_METHODS) || plugin.getSubscribedMethods().has(methodName)) {
        await pluginFunc(plugin, () => Promise.resolve());
      }
    }
  }

  async notifyConnectionChanged(
    changes: Set<HostChangeOptions>,
    skipNotificationForThisPlugin: ConnectionPlugin | null
  ): Promise<Set<OldConnectionSuggestionAction>> {
    const result = new Set<OldConnectionSuggestionAction>();
    await this.notifySubscribedPlugins(
      PluginManager.NOTIFY_CONNECTION_CHANGED_METHOD,
      async (plugin) => {
        result.add(await plugin.notifyConnectionChanged(changes));
        return Promise.resolve();
      },
      skipNotificationForThisPlugin
    );
    return result;
  }

  async notifyHostListChanged(changes: Map<string, Set<HostChangeOptions>>): Promise<void> {
    await this.notifySubscribedPlugins(
      PluginManager.NOTIFY_HOST_LIST_CHANGED_METHOD,
      async (plugin, func) => {
        await plugin.notifyHostListChanged(changes);
        return Promise.resolve();
      },
      null
    );
  }

  acceptsStrategy(role: HostRole, strategy: string) {
    let chain: Set<ConnectionPlugin> = PluginManager.STRATEGY_PLUGIN_CHAIN_CACHE.get(this._plugins);
    if (!chain) {
      chain = new Set();
      let acceptsStrategy: boolean = false;

      for (const plugin of this._plugins) {
        if (
          plugin.getSubscribedMethods().has(PluginManager.ALL_METHODS) ||
          plugin.getSubscribedMethods().has(PluginManager.ACCEPTS_STRATEGY_METHOD)
        ) {
          chain.add(plugin);
          if (!acceptsStrategy && plugin.acceptsStrategy(role, strategy)) {
            acceptsStrategy = true;
          }
        }
      }

      PluginManager.STRATEGY_PLUGIN_CHAIN_CACHE.set(this._plugins, chain);
      return acceptsStrategy;
    } else {
      for (const plugin of chain) {
        if (plugin.acceptsStrategy(role, strategy)) {
          return true;
        }
      }
    }

    return false;
  }

  getHostInfoByStrategy(role: HostRole, strategy: string, hosts?: HostInfo[]): HostInfo {
    let chain: Set<ConnectionPlugin> = PluginManager.STRATEGY_PLUGIN_CHAIN_CACHE.get(this._plugins);
    if (!chain) {
      chain = new Set();
      let host: HostInfo;

      for (const plugin of this._plugins) {
        if (
          plugin.getSubscribedMethods().has(PluginManager.ALL_METHODS) ||
          plugin.getSubscribedMethods().has(PluginManager.GET_HOST_INFO_BY_STRATEGY_METHOD)
        ) {
          chain.add(plugin);
          if (!host) {
            try {
              host = plugin.getHostInfoByStrategy(role, strategy, hosts);
            } catch (error) {
              // This plugin does not support the provided strategy, ignore the error and move on.
            }
          }
        }
      }
      PluginManager.STRATEGY_PLUGIN_CHAIN_CACHE.set(this._plugins, chain);
      if (host) {
        return host;
      }
    } else {
      for (const plugin of chain) {
        try {
          const host: HostInfo = plugin.getHostInfoByStrategy(role, strategy, hosts);
          if (host) {
            return host;
          }
        } catch (error) {
          // This plugin does not support the provided strategy, ignore the error and move on.
        }
      }
    }

    throw new AwsWrapperError("The driver does not support the requested host selection strategy: " + strategy);
  }

  static async releaseResources() {
    // This step allows all connection plugins a chance to clean up any dangling resources or
    // perform any last tasks before shutting down.

    const plugins = new Set<ConnectionPlugin>();
    for (const ref of PluginManager.PLUGINS) {
      PluginManager.PLUGIN_FINALIZER.unregister(ref);
      const plugin = ref.deref();
      if (plugin) {
        plugins.add(plugin);
      }
    }
    PluginManager.PLUGINS = new Set();

    for (const plugin of plugins) {
      if (PluginManager.implementsCanReleaseResources(plugin)) {
        try {
          await plugin.releaseResources();
        } catch (error) {
          // Do nothing
        }
      }
    }

    PluginManager.STRATEGY_PLUGIN_CHAIN_CACHE = new WeakMap();
    await CoreServicesContainer.releaseResources();
  }

  getConnectionProvider(hostInfo: HostInfo | null, props: Map<string, any>): ConnectionProvider {
    return this.connectionProviderManager.getConnectionProvider(hostInfo, props);
  }

  evictClient(client: ClientWrapper): boolean {
    return this.connectionProviderManager.evictClient(client);
  }

  private static implementsCanReleaseResources(plugin: any): plugin is CanReleaseResources {
    return plugin.releaseResources !== undefined;
  }

  getTelemetryFactory(): TelemetryFactory {
    return this.telemetryFactory;
  }

  getPluginInstance<T>(iface: new (...args: any[]) => T): T {
    for (const p of this._plugins) {
      if (p instanceof iface) {
        return p as T;
      }
    }
    throw new AwsWrapperError(Messages.get("PluginManager.unableToRetrievePlugin"));
  }

  isPluginInUse(plugin: any): boolean {
    for (const p of this._plugins) {
      if (p instanceof plugin) {
        return true;
      }
    }
    return false;
  }

  static registerPlugin(pluginCode: string, pluginFactory: typeof ConnectionPluginFactory) {
    ConnectionPluginChainBuilder.PLUGIN_FACTORIES.set(pluginCode, {
      factory: pluginFactory,
      weight: ConnectionPluginChainBuilder.WEIGHT_RELATIVE_TO_PRIOR_PLUGIN
    });
  }

  unwrapPlugin<T>(iface: new (...args: any[]) => T): T | null {
    if (!this._plugins) {
      return null;
    }

    for (const p of this._plugins) {
      if (p instanceof iface) {
        return p as T;
      }
    }
    return null;
  }
}
