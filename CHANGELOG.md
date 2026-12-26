# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/#semantic-versioning-200).

## [Unreleased]

### :magic_wand: Added

- Dialects for the routing endpoints of an [Aurora DB cluster group](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/databaseclustergroups.html) (preview), `aurora-db-cluster-group-pg` and `aurora-db-cluster-group-mysql`. The wrapper selects one of them from the endpoint host name and does not probe the server, so the routing endpoint no longer resolves to an Aurora dialect that describes whichever member cluster answered. Aurora data group and DB cluster group endpoints are now documented in [Database URL types compatibility](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/compatibility/CompatibilityEndpoints.md), including which plugins work at them ([PR #735](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/735)).

### :bug: Fixed

- The IAM Authentication, Federated Authentication and Okta Authentication plugins now redact the authentication token in their log messages, keeping only its first 10 and last 5 characters. The token is a presigned RDS URL that carries an access key id, a session token and a signature, so any log captured at debug level or finer previously contained a working database credential for the life of the token ([PR #734](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/734)).
- The Blue/Green Deployment Plugin now holds `execute()`, prepared statements and the MySQL transaction methods during a switchover, as it already did for `query()`. Previously, these calls ran against the old blue writer and could fail with a read-only error.
- `execute()` on a statement returned by the MySQL client's `prepare()` now runs through the plugins, so host monitoring and failover also cover prepared statements. A statement prepared before the client moved to another connection still belongs to the old connection and must be prepared again.
- The `failover`, `failover2` and `gdbFailover` plugins now also fail over when the connection is lost during `execute()`, a prepared statement or a MySQL transaction method. Previously, these calls returned the driver's error, and failover started only on the next `query()`.
- A connection lost during `COMMIT` now results in `TransactionResolutionUnknownError`, because the transaction may or may not have been committed. Previously, the failover plugins threw `FailoverSuccessError`, which tells the application to run the statement again.
- The wrapper now treats the PostgreSQL shutdown errors `57P01`, `57P02` and `57P03` as network errors, so the failover plugins fail over on the call that receives one. Previously, that call returned the driver's error, and failover started only on the next call.
- The Blue/Green Deployment Plugin now also routes the connections opened by the failover plugins and the topology monitor, so these connections wait during a switchover and go to the green cluster after it. Previously, they could reconnect to the old blue cluster.
- The Blue/Green Deployment Plugin now applies a new switchover phase as soon as it reads it from the database. Previously, it waited for a topology refresh and DNS lookups first, so queries could reach the blue writer after it became read-only.
- Topology refreshes requested by a connection, such as during failover, now return as soon as the new topology is available. Previously, they could return up to one second later.

### :crab: Changed

- The Blue/Green Deployment Plugin now holds all new connections to blue hosts while a switchover is in progress, for up to `bgConnectTimeoutMs`. `bgSuspendNewBlueConnections` is deprecated and has no effect.

## [3.1.0] - 2026-12-03

### :magic_wand: Added

- [Connection Lifetime Plugin](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheConnectionLifetimePlugin.md), enabled with the `connectionLifetime` plugin code, which limits how long a client uses one physical connection. Once a connection reaches `connectionLifetimeMs`, the next network-bound call triggers the action set by `connectionLifetimeAction`. With `reconnect`, the default, the plugin replaces the connection with a new one to the original host and throws `ConnectionLifetimeSuccessError`. With `close`, it closes the connection and throws `ConnectionLifetimeExpiredError`. The pending call does not run in either case, and the plugin takes no action inside a transaction ([PR #723](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/723), [PR #731](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/731)).
- The wrapper now recognizes RDS cluster group endpoints (`<name>.rw-<id>.db-cluster-group.<region>.rds.amazonaws.com` and its `ro-` reader form) and data group endpoints (`<name>.<id>.data-group.<region>.rds.amazonaws.com` and its `ro-` reader form). The Host Monitoring Plugin (`efm`) and the connection string host list provider no longer fail the connection when the wrapper cannot identify the instance behind it. They continue without the instance details ([PR #722](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/722)).
- `verifyInactiveClusterWriterEndpointConnectionType` parameter for the [Aurora Initial Connection Strategy Plugin](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheAuroraInitialConnectionStrategyPlugin.md#inactive-writer-cluster-endpoints). It controls whether the plugin verifies that a connection opened through a writer cluster endpoint that may be inactive is a writer. The writer endpoint of an Aurora Global Database secondary region is one example. The default, `writer`, keeps the previous behavior ([PR #727](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/727)).
- A [configuration assistant](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/NODEJS-WRAPPER-CONFIGURATION-ASSISTANT.md) document that AI coding tools can use to help configure the wrapper, linked from [Getting Started](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/GettingStarted.md) ([PR #707](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/707)).

### :crab: Changed

- `setSchema` on PostgreSQL and `setCatalog` on MySQL now treat the value as a schema or catalog name, not as SQL text, and quote it where needed, so names containing spaces or hyphens are set correctly ([PR #711](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/711)). This changes how some values are interpreted:
  - A PostgreSQL schema name that needs quoting is now matched exactly, including case. A plain name such as `MySchema` is still sent unquoted and folded to lower case; pass `"MySchema"` in double quotes to keep its case.
  - On MySQL, `setCatalog` always quotes the name with backticks, so the database name is used exactly as given.
  - A value written as an SQL string literal, such as `setSchema("'my_schema'")`, is now taken as a name that includes the single quotes, and sets a schema that does not exist. Pass the bare name, `setSchema("my_schema")`, instead.

### :bug: Fixed

- Setting `verifyOpenedConnectionType` to `none` now turns off role verification. The wrapper previously ignored the parameter and still ran a role query on every new connection, including each connection taken from a pool. The Aurora Initial Connection Strategy Plugin also ran another role query when it connected to a known reader instance ([PR #721](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/721), [Issue #717](https://github.com/aws/aws-advanced-nodejs-wrapper/issues/717)).
- The Blue/Green Deployment Plugin no longer starts status monitoring with a database dialect that does not support blue/green deployments ([PR #724](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/724)).
- The Blue/Green Deployment Plugin now keeps the cluster endpoints read from the status table when it collects the topology. Previously, it dropped them. Connect and execute routings created for a specific host now match that host, where they previously did not match any host ([PR #719](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/719)).
- The blue/green `No entries in status table` message is now logged at debug level instead of warning ([PR #712](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/712)).
- The Prisma example now imports `AwsPgClient` from `aws-advanced-nodejs-wrapper/pg` and pins `prisma` to `6.0.1` ([PR #726](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/726)).

## [3.0.1] - 2026-10-21

### :crab: Changed

- The OpenTelemetry SDK, exporter and instrumentation packages are no longer peer dependencies of the wrapper. If you enable telemetry, add the packages your backend needs to your own dependencies. See [Telemetry](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/Telemetry.md) ([PR #709](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/709)).
- The optional `axios` peer dependency is now `^1.20.0`, up from `^1.18.1`. Upgrade `axios` if you use the [Federated Authentication](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheFederatedAuthPlugin.md) or [Okta Authentication](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheOktaAuthPlugin.md) plugins ([PR #704](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/704)).
- Updated the [Telemetry](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/Telemetry.md) documentation with per-backend install instructions and a complete OpenTelemetry SDK setup example ([PR #709](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/709)).

### :bug: Fixed

- The monitor cleanup task now continues after a failed monitor check. An error during the check previously ended the task, leaving expired and stuck monitors in place for the rest of the process ([PR #703](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/703)).
- Monitor and error details now appear in log messages instead of `{}` ([PR #703](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/703)).
- The Aurora Global Database region count query is now schema-qualified, so it resolves correctly regardless of the session `search_path` ([PR #702](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/702)).
- The wrapper no longer requires `@opentelemetry/sdk-node` to enable telemetry ([PR #709](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/709)).
- Parameter `telemetrySubmitTopLevel` spelling corrected to `telemetrySubmitToplevel` in [Telemetry](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/Telemetry.md) ([PR #709](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/709)).
- Failover is now triggered by read-only connection errors on MySQL when using `strict-writer` failover mode ([PR #692](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/692)).
- Corrected the `AwsPoolConfig` import in the [Using the Connection Pool](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/UsingTheConnectionPool.md) samples.

## [3.0.0] - 2026-08-20

### :boom: Breaking Changes

- `clusterId` is no longer derived automatically, and applications that connect to more than one database cluster must now set it explicitly. Previously the wrapper generated a cluster id from the connection URL and, for AWS RDS clusters, converged connections made through instance endpoints, IP addresses or custom domains onto the cluster endpoint's id. That derivation, along with the suggested and primary cluster id caches, has been removed: `clusterId` is now taken only from the configuration parameter and defaults to `1` for every connection. An application that connects to several clusters without setting a distinct `clusterId` per cluster will have all of them share the same topology cache and monitor entries, which leads to incorrect topology and failover to the wrong cluster. Give every cluster its own value, and use the same value for every connection to a given cluster. See [Cluster ID](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/ClusterId.md).
- Optional runtime dependencies are no longer installed for you. `@opentelemetry/api`, `http-cookie-agent` and `tough-cookie` moved from `dependencies` to optional `peerDependencies`, and the OpenTelemetry SDK packages (`@opentelemetry/context-async-hooks`, `@opentelemetry/resources`, `@opentelemetry/sdk-trace-base`, `@opentelemetry/semantic-conventions`) are no longer declared by the wrapper at all. Applications that use telemetry, or the [Federated Authentication](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheFederatedAuthPlugin.md) and [Okta Authentication](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheOktaAuthPlugin.md) plugins, must add the packages they need to their own dependencies.
- Client constructors are typed. `AwsPgClient`, `AwsPgPoolClient`, `AwsMySQLClient` and `AwsMySQLPoolClient` now accept `AwsPgClientConfig` / `AwsMySQLClientConfig` in place of `any`, so TypeScript rejects unknown or misspelled connection properties at compile time. This is a compile-time change only; runtime behaviour is unchanged. Configurations that relied on the untyped parameter may need corrections.
- `any` has been removed from the external API. Most visibly, `query()` on the MySQL clients now resolves to `[T, FieldPacket[]]` rather than `[T, any]`. Code that consumed those results loosely may need type updates.

### :magic_wand: Added

- Support for [Amazon Aurora Global Databases](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/GlobalDatabases.md), including in-region and cross-region failover, global writer endpoint recognition and stale DNS handling.
- [Global Database Failover Plugin](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheGlobalDbFailoverPlugin.md), which adds the notion of a home region and lets failover behaviour be configured separately for the in-home and out-of-home cases.
- [Global Database Read/Write Splitting Plugin](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheGlobalDbReadWriteSplittingPlugin.md), which can constrain new connections to a home region.
- [Restricting Aurora Global Database access by region](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingGlobalAuroraAccessibleRegions.md) with the `gdbAccessibleRegions` parameter.
- [Monitoring connection priority](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingMonitoringConnectionPriority.md), which directs the topology monitor's connection to a preferred host type or region.
- Exported configuration types `AwsClientConfig`, `AwsPgClientConfig` and `AwsMySQLClientConfig`.

### :crab: Changed

- Renamed the PostgreSQL client to `AwsPgClient` and its pooled connection type to `AwsPgPooledConnection` for consistent `Pg` casing across the `pg` module. This is a non-breaking change.
- PostgreSQL dialect queries are now schema-qualified, so they resolve correctly regardless of the session `search_path`.

### :warning: Deprecated

- `AwsPGClient` and `AwsPGPooledConnection` are now deprecated. They remain exported as backwards-compatible aliases of `AwsPgClient` and `AwsPgPooledConnection` and behave identically, so existing code continues to work without modification. Update imports to the new names; the deprecated aliases are scheduled for removal in the next major release.

### :bug: Fixed

- IAM, Federated Authentication and Okta authentication now work against Aurora MySQL. Aurora asks a token-authenticated user for the `mysql_clear_password` authentication plugin, which the underlying driver refuses unless `enableCleartextPlugin` is set; the wrapper now enables it when a token-based authentication plugin is in use and the connection is encrypted. See [MySQL requires an encrypted connection](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheIamAuthenticationPlugin.md#mysql-requires-an-encrypted-connection).
- Failover is now triggered by read-only connection errors when using `strict-writer` failover mode.

## [2.1.1] - 2026-05-28

### :magic_wand: Added

- Added Aurora Initial Connection Strategy Plugin as one of default plugins enabled. To learn more about the plugin, [see the documentation here.](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheAuroraInitialConnectionStrategyPlugin.md)

### :bug: Fixed

- Prevent process crash during Aurora failover when using the PostgreSQL client, addresses [issue #620](https://github.com/aws/aws-advanced-nodejs-wrapper/issues/620) ([PR #621](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/621)).

## [2.1.0] - 2026-01-15

### :magic_wand: Added

- New connection properties for users to load custom Secrets [using the AWS Secrets Manager Authentication Plugin](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheAwsSecretsManagerPlugin.md).

### :bug: Fixed

- Aurora Initial Connection Strategy Plugin incorrectly erroring out during initial connections when using instance endpoints ([PR #601](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/601)).
- Event listeners not properly removed resulting in unnecessary warning, addresses [issue #598](https://github.com/aws/aws-advanced-nodejs-wrapper/issues/598).
- Runtime dependency configuration causing import errors in certain environments ([PR #592](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/592)).

## [2.0.1] - 2025-10-17

### :bug: Fixed

- Limitless Connection Plugin to properly round the load metric values for Limitless transaction routers ([PR #557](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/557)).

### :crab: Changed

- Update documentation for Blue/Green Support ([PR #564](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/564)).
- Add qualifiers to PostgreSQL SQL statements ([PR #574](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/574)).

## [2.0.0] - 2025-09-11

### :magic_wand: Added

- [Connection Pool](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/UsingTheConnectionPool.md).
- [Exported additional API compatible with the community drivers](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/UsingTheAwsClients.md).

## [1.3.0] - 2025-07-28

### :magic_wand: Added

- [Blue/Green deployment support](https://github.com/aws/aws-advanced-nodejs-wrapper/blob/main/docs/using-the-nodejs-wrapper/using-plugins/UsingTheBlueGreenPlugin.md#bluegreen-deployment-plugin).
- More extensive integration tests for existing plugins.

### :crab: Changed

- Improve the force connect pipeline ([PR #480](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/480)).

### :bug: Fixed

- Incorrect caching in the plugin chain, reducing performance overhead ([PR #464](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/464)).
- Incorrect transaction level tracked in session states ([PR #504](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/504)).

## [1.2.0] - 2025-03-12

### :magic_wand: Added

- Enhanced Failover Monitoring 2 Plugin. See [Using The Host Monitoring Plugin](./docs/using-the-nodejs-wrapper/using-plugins/UsingTheHostMonitoringPlugin.md#host-monitoring-plugin-v2).
- Custom Endpoint Plugin. See [Using the Custom Endpoint Plugin](./docs/using-the-nodejs-wrapper/using-plugins/UsingTheCustomEndpointPlugin.md).
- Failover 2 Plugin. See [Using the Failover 2 Plugin](./docs/using-the-nodejs-wrapper/using-plugins/UsingTheFailover2Plugin.md).
- Documentation on [session state](./docs/using-the-nodejs-wrapper/SessionState.md), [driver dialects](./docs/using-the-nodejs-wrapper/DriverDialects.md), [fastest response strategy](./docs/using-the-nodejs-wrapper/using-plugins/UsingTheFastestResponseStrategyPlugin.md), and [maintenance](./MAINTENANCE.md).

### :crab: Changed

- More robust MySQL catalog usage detection ([PR #366](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/366)).
- Changed connection tracker to update after reader failover to new connection ([PR #356](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/356)).
- Improved documentation instructions for integration tests and running code samples ([PR #370](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/370) & [PR #374](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/374)).

### :bug: Fixed

- Usage of setQueryTimeout for MySQL2DriverDialect ([PR #393](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/393)).
- Retrieving keep alive settings ([PR #395](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/395)).
- Reader failover to wait for complete batch ([PR #390](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/390)).
- EFM2 abort and stop monitoring on dead connection ([PR #415](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/415)).
- Check if first connection after failover is stale ([PR #416](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/416)).

## [1.1.0] - 2024-12-12

### :magic_wand: Added

- [Configuration Profiles](./docs/using-the-nodejs-wrapper/UsingTheNodejsWrapper.md#configuration-profiles) provide an alternative way of loading plugins and providing configuration parameters ([PR #338](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/338)).
- New network related [configuration parameters](./docs/using-the-nodejs-wrapper/UsingTheNodejsWrapper.md#aws-advanced-nodejs-wrapper-parameters):
  - setKeepAlive method ([PR #339](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/339))
  - set connect and query timeouts ([PR #342](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/342))
- Fastest Response Strategy Plugin selects reader based on fastest response time ([PR #345](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/345)).
- Simple connection tutorial using Prisma ORM. See [Using The NodeJS Wrapper with Prisma ORM](./examples/prisma_example/README.md).
- Added configuration parameter connectionProvider ([PR #330](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/330)).
  - This replaces the setConnectionProvider method. For an example, see: [Using Internal Connection Pooling](./docs/using-the-nodejs-wrapper/using-plugins/UsingTheReadWriteSplittingPlugin.md/#internal-connection-pooling).

### :crab: Changed

- Deprecated configuration parameter [mysqlQueryTimeout](./docs/using-the-nodejs-wrapper/UsingTheNodejsWrapper.md#aws-advanced-nodejs-wrapper-parameters).
- Updated documentation on host patterns, custom endpoints, and prerequisites for the Okta and ADFS Plugins ([PR #319](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/319) & [PR #327](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/327)).
- Migrated to AWS JS SDK v3 ([PR #331](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/331)).
- Optimized getHostInfoByStrategy and acceptsStrategy calls for the Plugin Manager ([PR #332](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/332)).
- Updated AwsClient#releaseResources to be a static method called at the end of an application ([PR #333](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/333) & [PR #347](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/347)).
- Updated Session State logging to display false values ([PR #337](https://github.com/aws/aws-advanced-nodejs-wrapper/pull/337)).

## [1.0.0] - 2024-11-19

The Amazon Web Services (AWS) Advanced NodeJS Wrapper allows an application to take advantage of the features of clustered Aurora databases.

[3.1.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/3.0.1...3.1.0
[3.0.1]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/3.0.0...3.0.1
[3.0.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/2.1.1...3.0.0
[2.1.1]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/2.1.0...2.1.1
[2.1.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/2.0.1...2.1.0
[2.0.1]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/2.0.0...2.0.1
[2.0.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/1.3.0...2.0.0
[1.3.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/1.2.0...1.3.0
[1.2.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/1.1.0...1.2.0
[1.1.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/compare/1.0.0...1.1.0
[1.0.0]: https://github.com/aws/aws-advanced-nodejs-wrapper/releases/tag/1.0.0
