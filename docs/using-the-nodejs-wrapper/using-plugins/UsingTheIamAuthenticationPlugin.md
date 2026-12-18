# AWS IAM Authentication Plugin

## What is IAM?

AWS Identity and Access Management (IAM) grants users access control across all Amazon Web Services. IAM supports granular permissions, giving you the ability to grant different permissions to different users. For more information on IAM and it's use cases, please refer to the [IAM documentation](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction.html).

## AWS IAM Database Authentication

The AWS Advanced NodeJS Wrapper supports Amazon AWS Identity and Access Management (IAM) authentication. IAM database authentication use is limited to certain database engines. For more information on limitations and recommendations, please [review the IAM documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.html).

## Prerequisites

- This plugin requires the following packages to be installed:
  - [@aws-sdk/rds-signer](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-rds-signer/)
  - [@smithy/types](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-smithy-types/)
  - [@aws-sdk/credential-providers](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-credential-providers/)

## How do I use IAM with the AWS Advanced NodeJS Wrapper?

1. Enable AWS IAM database authentication on an existing database or create a new database with AWS IAM database authentication on the AWS RDS Console:
   1. If needed, review the documentation about [creating a new database](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateDBInstance.html).
   2. If needed, review the documentation about [modifying an existing database](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.DBInstance.Modifying.html).
2. Set up an [AWS IAM policy](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.IAMPolicy.html) for AWS IAM database authentication.
3. [Create a database account](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.DBAccounts.html) using AWS IAM database authentication. This will be the user specified in the connection parameters.
   1. Connect to your database of choice using primary logins.
      1. For a MySQL database, use the following command to create a new user:<br>
         `CREATE USER example_user_name IDENTIFIED WITH AWSAuthenticationPlugin AS 'RDS';`
      2. For a PostgreSQL database, use the following command to create a new user:<br>
         `CREATE USER db_userx; GRANT rds_iam TO db_userx;`
4. If connecting to a Multi-AZ deployment or using the Blue/Green plugin with a Blue/Green deployment, ensure the IAM user has access to required tables. See [Connecting with Multi-AZ or Blue/Green Deployments](UsingTheIamAuthenticationPlugin.md#connecting-with-multi-az-or-bluegreen-deployments) for specifics.
5. Add the plugin code `iam` to the [`plugins`](../UsingTheNodejsWrapper.md#connection-plugin-manager-parameters) connection parameter.

| Parameter            | Value    |                 Required                  | Description                                                                                                                                                                                                                                | Default Value                                    | Example Value                                       |
| :------------------- | :------- | :---------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------- | :-------------------------------------------------- |
| `iamDefaultPort`     | `string` |                    No                     | This property will override the default port that is used to generate the IAM token. The default port is determined based on the underlying database.                                                                                      | `null`                                           | `1234`                                              |
| `iamHost`            | `string` | Only required when using custom endpoints | This property will override the default hostname that is used to generate the IAM token.                                                                                                                                                   | The host value from the connection configuration | `database.cluster-hash.us-east-1.rds.amazonaws.com` |
| `iamRegion`          | `string` |                    No                     | This property will override the default region that is used to generate the IAM token. If the property is not set, the wrapper will attempt to parse the region from the host provided in the configuration parameters.                    | `null`                                           | `us-east-2`                                         |
| `iamTokenExpiration` | `number` |                    No                     | This property determines how long an IAM token is kept in the driver cache before a new one is generated. The default expiration time is set to be 15 minutes. Note that IAM database authentication tokens have a lifetime of 15 minutes. | `900`                                            | `600`                                               |

This plugin requires a valid set of AWS credentials to retrieve the database credentials from AWS Secrets Manager. The AWS credentials must be located in [one of these locations](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-credential-providers/#fromNodeProviderChain) supported by the AWS SDK's default credentials provider. See also at [AWS Credentials Configuration](../custom-configuration/AwsCredentialsConfiguration.md)

### MySQL requires an encrypted connection

A MySQL user created with `AWSAuthenticationPlugin` authenticates by sending the generated token using the server's `mysql_clear_password` authentication plugin, which transmits the token in plaintext at the protocol level. The underlying MySQL driver refuses that plugin unless `enableCleartextPlugin` is enabled.

**Set the `ssl` connection property when using `iam` with MySQL.** The wrapper then enables `enableCleartextPlugin` for you, so the token is only ever sent over an encrypted connection:

```typescript
const client = new AwsMySQLClient({
  host: "database.cluster-xyz.us-east-2.rds.amazonaws.com",
  port: 3306,
  user: "example_user_name",
  database: "mydb",
  plugins: "iam",
  ssl: {
    ca: readFileSync("path/to/ssl/certificate.pem").toString()
  }
});
```

If `ssl` is not configured, the wrapper logs a warning and leaves `enableCleartextPlugin` unset, and the connection attempt fails — sending an authentication token unencrypted is not something the wrapper will do implicitly. Set `enableCleartextPlugin: true` yourself only if you have accepted that risk. An explicit value always takes precedence over the wrapper's default.

The same applies to the [`federatedAuth`](./UsingTheFederatedAuthPlugin.md) and [`okta`](./UsingTheOktaAuthPlugin.md) plugins, which also authenticate with a generated token. PostgreSQL is unaffected.

### Connecting with Multi-AZ or Blue/Green Deployments

The following additional permissions are required when connecting to a Multi-AZ deployment or using the Blue/Green plugin with a Blue/Green deployment.

| Engine | Deployment             | Additional Required Permissions                                                                                                                       |
| ------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| mysql  | Multi-AZ or Blue/Green | `GRANT SELECT ON mysql.* TO '" + dbUser + "'@'%'`                                                                                                     |
| pg     | Multi-AZ               | `CREATE EXTENSION rds_tools`<br>`GRANT USAGE ON SCHEMA rds_tools TO " + dbUser`<br>`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA rds_tools TO " + dbUser` |

### Connecting with Aurora Data Groups and DB Cluster Groups

> [!NOTE]
> The wrapper parses the AWS region from an [Aurora data group endpoint](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-data-groups-endpoints.html) host name, so `iamRegion` is not needed there.

> [!WARNING]
> IAM database authentication is not available yet at the [Aurora DB cluster group routing endpoint](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/databaseclustergroups-connection-management.html), so connect directly to a member cluster to use this plugin.
> See [IAM and API permissions](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/databaseclustergroups-iam.html).

## Using the IAM Authentication Plugin with Custom Endpoints

When using AWS IAM database authentication with a custom domain or an IP address, in addition to the `clusterInstanceHostPattern` variable, the `iamHost` must be specified and must point to a valid Amazon endpoint, i.e. `db-identifier.cluster-XYZ.us-east-2.rds.amazonaws.com`.

For instance, if you are connecting to an instance with the IP address of `12.345.678.90` and an instance endpoint of `db-identifier.XYZ.us-east-2.rds.amazonaws.com` and you are connecting using the IP endpoint, your connection configuration should look like the following:

```ts
const config = {
  host: "12.345.678.90",
  port: port,
  user: username,
  plugins: "iam",
  database: database,
  iamRegion: "us-east-1",
  iamHost: "db-identifier.XYZ.us-east-2.rds.amazonaws.com",
  clusterInstanceHostPattern: "?.XYZ.us-east-2.rds.amazonaws.com",
  ssl: {
    ca: readFileSync("path/to/ssl/certificate.pem").toString()
  }
};
```

You can learn more about `clusterInstanceHostPattern` [here](../UsingTheNodejsWrapper.md#host-pattern).

## Sample code

[IAM Authentication Plugin example for PostgreSQL](../../../examples/aws_driver_example/aws_iam_authentication_postgresql_example.ts)<br>
[IAM Authentication Plugin example for MySQL](../../../examples/aws_driver_example/aws_iam_authentication_mysql_example.ts)

## Using IAM Authentication with Global Databases

When using IAM authentication with [Amazon Aurora Global Databases](https://aws.amazon.com/rds/aurora/global-database/), the IAM user or role requires the additional `rds:DescribeGlobalClusters` permission. This permission allows the driver to resolve the Global Database endpoint to the appropriate regional cluster for IAM token generation.

Example IAM policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["rds-db:connect", "rds:DescribeGlobalClusters"],
      "Resource": "*"
    }
  ]
}
```
