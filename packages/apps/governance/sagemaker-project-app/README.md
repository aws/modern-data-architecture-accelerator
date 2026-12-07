# SageMaker Project

> **Note:** This documentation is also available in a rendered format [here](https://aws.github.io/modern-data-architecture-accelerator/packages/apps/governance/sagemaker-project-app/index.html).

Deploys SageMaker Unified Studio projects, project profiles, and associated data sources for organizing and managing analytics workloads within a SageMaker domain. Use this module when you need to create governed analytics projects within SageMaker Unified Studio, with data sources imported from your Glue Catalog, S3 or an existing Redshift warehouse for team-based data exploration and publishing, and Redshift subscription targets for subscribing to other projects' data.

Note: SageMaker Projects can also be deployed via the [DataOps Project module](../../dataops/dataops-project-app/README.md), allowing for automatic registration of Glue-based data sources and discovery of data assets. This module can be used when all data assets will be created and consumed entirely within SageMaker.

---

## Deployed Resources

This module deploys and integrates the following resources:

**Project Profiles** - Enables blueprints for use in projects, with configurable environment templates.

**Projects** - SageMaker Unified Studio (DataZone V2) projects created within a domain.

**Data Sources** - Allows importing of existing Glue databases, raw S3 locations, or Redshift tables (over a declared connection) as data sources into SageMaker projects for publishing.

**Connections** - Connections from a project to existing Redshift Serverless workgroups or provisioned clusters, in the project's Tooling environment, with secret, username/password, IAM or IAM Identity Center authentication. Each connection's ID is published to SSM at `<ssmPath>/project/<key>-connection-<connectionKey>/connection-id`. See [Redshift Connections, Data Sources and Subscription Targets](#redshift-connections-data-sources-and-subscription-targets).

**Subscription Targets** - Redshift subscription targets that tell DataZone where to materialize Redshift tables a project subscribes to, as views in one schema of a connection's database.

**Metadata Form Types** - Project-owned DataZone metadata form types, defined declaratively by their fields. MDAA assembles the Smithy model, so config authors do not write Smithy. See [Metadata Form Types](#metadata-form-types) below for naming rules and the domain-redeploy prerequisite.

**Glossaries** - Project-owned DataZone business glossaries and terms, defined declaratively. A metadata form field's `glossaryId` can reference a declared glossary or term, resolved to the glossary's deploy-time ID. A term's `relatesTo` is wired by a separate custom resource (and its own Lambda handler) once every glossary/term in the project exists. See [Glossaries](#glossaries) below for the config surface and the domain-redeploy prerequisite.

**Environment ID Resolution** - For each `environmentConfigs` entry, a Lambda-backed custom resource (`Custom::EnvironmentIdResolver`) resolves the environment's live ID and publishes it to an SSM parameter at `<ssmPath>/project/<key>-env-<configKey>/environment-id` when the entry is first deployed, for use with the optional `environmentId` property. Setting `environmentId` is required to rename a project (or make any other change) once its environments are already `ACTIVE` - DataZone rejects such updates addressed by configuration name. See [RENAMING_PROJECTS.md](../../../constructs/L2/datazone-constructs/RENAMING_PROJECTS.md) for details.

**Project User Role** - For each project, the IAM role that DataZone creates for the project's Tooling environment (`datazone_usr_role_<projectId>_<environmentId>`) is published to SSM at `<ssmPath>/project/<key>/user-role-arn` and `<ssmPath>/project/<key>/user-role-name`, with matching stack outputs. `<key>` is the project's key under `projects`, with any character outside `[a-zA-Z0-9_.-]` replaced by `-`. Other modules can reference the role by the parameter instead of hard-coding a name that changes whenever the project is recreated:

```yaml
# For example, in a dataops-project config
projectExecutionRoles:
  - arn: ssm:/<org>/<domain>/<module>/project/<key>/user-role-arn
```

After a project is recreated, redeploy this module and then the consumer to pick up the new role; the consumer config stays the same. The parameters are standard-tier and can only be read in the account that deploys this module: Parameter Store shares only advanced-tier parameters across accounts. If a parameter already exists at either path, for example one written by a customization, delete it before upgrading; otherwise the stack update fails because CloudFormation can't create a parameter that already exists.

![datazone](../../../constructs/L3/governance/sagemaker-project-l3-construct/docs/SageMaker-Project.png)

---

## Related Modules

- [SageMaker (Domain)](../sagemaker-app/README.md) — Deploy the SageMaker domain that hosts projects created by this module
- [DataOps Project](../../dataops/dataops-project-app/README.md) — Alternative way to deploy SageMaker projects with automatic Glue data source registration
- [Glue Catalog Settings](../glue-catalog-app/README.md) — Configure cross-account Glue Catalog access for data sources imported into SageMaker projects
- [Lake Formation Access Control](../lakeformation-access-control-app/README.md) — Manage fine-grained Lake Formation grants for data sources used by SageMaker projects
- [Lake Formation Settings](../lakeformation-settings-app/README.md) — Enable `enableRedshiftManageAccess` in each account where a project publishes Redshift data sources or declares Redshift `subscriptionTargets`

---

## Security/Compliance Details

This module is designed in alignment with MDAA security/compliance principles and CDK nag rulesets. Additional review is recommended prior to production deployment, ensuring organization-specific compliance requirements are met.

- **Encryption at Rest**:
  - Projects inherit the domain-level customer-managed KMS encryption configuration
- **Least Privilege**:
  - Projects are scoped to specific domain units and project profiles
  - Glue-based data sources use Lake Formation access control grants for fine-grained permissions on imported Glue databases
  - S3-based data sources grant the project's environment user role IAM read (list and get) on the registered bucket and prefix; the bucket policy and KMS key must also allow that role
  - Registering an S3 Access Grants location (`registerS3AccessGrantLocation`) is optional and additive
  - When `domainConfigSSMParam` is a cross-account ARN and the project declares `metadataForms`, form types are created through this account's form-type bridge role in the domain account. That role is created by the SageMaker domain module, is trusted only by this account's custom-resource role, and is permitted only `CreateFormType`/`GetFormType`/`DeleteFormType`. This module adds the bridge role as a `PROJECT_OWNER` of this project.
  - A Redshift connection's `secretKmsKeyArn` grants the project's user role `kms:Decrypt` on that key only for calls made through Secrets Manager, in a CloudFormation-owned policy removed with the connection
  - Redshift data sources make no Lake Formation grant: access is governed by the connection's database user or identity
- **Credentials**:
  - A `usernamePassword` connection's `password` must be a `{{resolve:secretsmanager:...}}` dynamic reference; a literal password fails synth, so none lands in config or in the synthesized template

---

## AWS Service Endpoints

When DataZone blueprints provision VPC-bound environments (e.g., SageMaker Studio, Athena, Glue), the following VPC endpoints may be required if public AWS service endpoint connectivity is unavailable (e.g., private subnets without NAT gateway, firewalled environments, or PrivateLink-only architectures). Specific endpoints depend on which blueprints are enabled:

| AWS Service       | Endpoint Service Name                      | Type      |
| ----------------- | ------------------------------------------ | --------- |
| DataZone          | `com.amazonaws.{region}.datazone`          | Interface |
| SageMaker API     | `com.amazonaws.{region}.sagemaker.api`     | Interface |
| SageMaker Runtime | `com.amazonaws.{region}.sagemaker.runtime` | Interface |
| SageMaker Studio  | `com.amazonaws.{region}.studio`            | Interface |
| Athena            | `com.amazonaws.{region}.athena`            | Interface |
| Glue              | `com.amazonaws.{region}.glue`              | Interface |
| Lake Formation    | `com.amazonaws.{region}.lakeformation`     | Interface |
| KMS               | `com.amazonaws.{region}.kms`               | Interface |
| S3                | `com.amazonaws.{region}.s3`                | Gateway   |
| CloudWatch Logs   | `com.amazonaws.{region}.logs`              | Interface |
| STS               | `com.amazonaws.{region}.sts`               | Interface |
| EFS               | `com.amazonaws.{region}.elasticfilesystem` | Interface |

---

## Configuration

### MDAA Config

Add the following snippet to your mdaa.yaml under the `modules:` section of a domain/env in order to use this module:

```yaml
sagemaker-project: # Module Name can be customized
  module_path: '@aws-mdaa/sagemaker-project' # Must match module NPM package name
  module_configs:
    - ./sagemaker-project.yaml # Filename/path can be customized
```

### Project Profiles

Every project profile includes two reserved environments, `Tooling` (deployment order 1) and `DataLake` (order 2), ahead of the environments listed under `environments`. An entry named `Tooling` or `DataLake`, in the profile or in its `environmentsTemplate`, configures the reserved environment instead of adding another one. Its `parameters.overrides` are merged with the module's compliance overrides. A profile's own entry replaces the template's entry for that environment entirely: a template that sets `DataLake.deploymentMode: ON_DEMAND` has no effect on a profile that also lists `DataLake`, unless the profile's entry sets it too.

`DataLake` honors `deploymentMode` and defaults to `ON_CREATE`. With `ON_DEMAND`, projects created on the profile don't get the DataLake (Lakehouse database) environment until a project member adds it in SageMaker Unified Studio. A project `environmentConfigs` entry keyed on `DataLake` then has no environment to resolve when it is deployed, so its `environment-id` SSM parameter holds `UNRESOLVED`. This doesn't block the deploy, but the value stays `UNRESOLVED` after a member adds the environment; look the ID up with `aws datazone list-environments` instead. The module waits only for the Tooling environment when it deploys a project: Glue data sources use the Tooling environment's `LAKEHOUSE` connection, and Lake Formation grants go to its user role.

`Tooling` is always `ON_CREATE` because the other environments depend on it, and both reserved deployment orders are fixed. A `Tooling.deploymentMode` of `ON_DEMAND`, or any other `deploymentOrder` on either reserved environment, is ignored with a synth warning.

### Data Sources

A project's `dataSourceDefaults` supplies `publishOnImport`, `enableSetting`, `schedule`, `recommendation`, `autoImportDataQualityResult`, and `filterExpressions` values inherited by every Glue database (`databaseName`) and Redshift (`redshift`) entry in `dataSources` (`autoImportDataQualityResult` applies to Glue only, and setting it directly on a `redshift` entry fails synth); an `s3` entry has no equivalent `AWS::DataZone::Connection` properties, so these defaults are silently not applied to it, and setting one of these fields directly on an `s3` entry itself (rather than inheriting it) fails synth with a clear error. A Glue database data source that sets one of these fields itself replaces the corresponding default entirely for that field — fields are not deep-merged, so a data source overriding `schedule` must supply the whole `schedule` object, not just the part that differs. There is no way for a data source to opt out of an inherited `schedule` other than setting its own `enableSetting` to `DISABLED`, which disables the whole data source.

In the DataOps Project module's SMUS (`sagemaker`) mode, `sagemaker.project.dataSourceDefaults` also applies to the project's own database-backed data sources (`databases.<db>.createSagemakerDatasource`/`createDatazoneDatasource`), since those share this module's `SageMakerProjectProps` type; see that module's README.

A Glue database or Redshift data source's `metadataForms` attaches the project's own `metadataForms` (declared under the same project, in any order relative to `dataSources`) to every asset the data source imports, pre-populating form field values via `content`. The map key must match a key declared under the project's `metadataForms` and reference an `ENABLED` form; `content`, if set, must be valid JSON naming only fields the form declares, and every field the form declares `required: true` must be present (via `content` or otherwise). Any violation fails synth with a clear error. `metadataForms` applies to Glue database (`databaseName`) and Redshift (`redshift`) data sources — setting it on an `s3` data source fails synth, since an `AWS::DataZone::Connection` has no equivalent property.

### Redshift Connections, Data Sources and Subscription Targets

MDAA links a project to a Redshift warehouse that already exists, typically one provisioned by another team or IaC tool; it does not create or modify the warehouse. A project declares `connections`, then refers to them by key from `dataSources.<key>.redshift` (to publish) and from `subscriptionTargets` (to subscribe). One connection can do both, and a project can declare several connections to the same warehouse, for example a `secret` connection for publishing and subscribing plus an `idc` connection for per-user querying.

**Authentication modes** (`connections.<key>.redshift.authentication.type`):

| Mode | Fields | Database identity | Supports subscription targets |
|---|---|---|---|
| `secret` (default) | `secretArn`, optional `secretKmsKeyArn` | The user stored in the secret | Yes |
| `usernamePassword` | `username`, `password` (`{{resolve:secretsmanager:...}}`) | The given user; DataZone stores the credentials in Secrets Manager | No |
| `iam` | none | `IAMR:<identity>`, or `IAMR:<tag>` with the `RedshiftDbUser` principal tag | No |
| `idc` | none | The member's IAM Identity Center identity (trusted identity propagation) | No |

`iam` and `idc` store no credentials. `idc` sets `EnableTrustedIdentityPropagation` and needs, outside this module: a domain that supports trusted identity propagation, `enableTrustedIdentityPropagationPermissions` on the project profile's Tooling blueprint (set through `projectProfiles.<profile>.environments.Tooling.parameters.overrides`), a warehouse integrated with an IAM Identity Center application, and Lake Formation grants made directly to Identity Center users or groups. It also needs the project and the warehouse in the same account, so `idc` can't be combined with `accessRole`. Redshift data sources over `iam` or `idc` connections are not covered by AWS documentation; validate them in a non-production account first.

**Replacement.** A replaced connection gets a new ID, and anything built on the old one (for example a QuickSight data source) must be updated. DataZone replaces a connection when its name changes; the name is the connection's `nameOverride` (see [Custom Names](#custom-names)) or, without one, generated from the naming config and the connection key. Renaming the key or the module also replaces the connection, because either changes its CloudFormation resource. Changing `authentication.type` needs a new key too: `idc` forces replacement, and DataZone can't remove stored credentials from a connection. Connection names are unique per project, and the new connection is created before the old one is deleted. So when a `nameOverride` is set (on a connection or an `s3` data source), a key rename, module rename or `authentication.type` switch must change the override in the same deploy, or remove the old entry in an earlier deploy; otherwise the create fails and the stack rolls back. Changing the database, secret, host or port updates the connection in place.

**Tag contract for external resources.** MDAA does not tag the warehouse or the secret, since they belong to another stack. The policies DataZone attaches to project roles match on these tags:

- Workgroup and namespace (or cluster): `for-use-with-all-datazone-projects=true`, and no `AmazonDataZoneEnvironment` tag (`SageMakerStudioProjectUserRolePolicy`, statement `ExistingRedshiftCompute`).
- Secret: `AmazonDataZoneProject=<projectId>` (statement `AllowGetSecretForRedShift`) or `for-use-with-all-datazone-projects=true` (statement `DataConnectionAllProjectResources`) lets the project's user role read it. DataZone reads the secret as that role when it creates a Redshift data source, so a secret behind a data source must be readable at that deploy. Fulfilling a subscription to a data source's assets also requires `AmazonDataZoneProject=<projectId>` on its connection's secret, which `for-use-with-all-datazone-projects=true` does not satisfy. Either deploy the connection first, tag the secret with the project ID, and add the data source in a later deploy, or tag it `for-use-with-all-datazone-projects=true` for the first deploy (every project's user role can then read it) and add `AmazonDataZoneProject=<projectId>` before any subscription is approved. MDAA publishes the project's name to SSM (`<ssmPath>/project/<key>/<key>`), not its ID; the external IaC can look the ID up by name, for example with `aws datazone list-projects --domain-identifier <domainId> --name <name>`.
- Secret: `AmazonDataZoneDomain=<domainId>`, which the manage-access role statement added by `lakeformation-settings` `enableRedshiftManageAccess` matches on.

**Data sources.** A `redshift` data source imports through its connection, which supplies the warehouse, database and credentials. Each `relationalFilters` entry's database must be the connection's database, which is also its default; omitting `relationalFilters` imports every schema of that database. A filter's own `filterExpressions` take precedence over the data source's, which take precedence over `dataSourceDefaults`. Pointing an existing data source at another connection recreates it. DataZone validates a data source when it creates it, so the deploy fails unless the project's user role can read the connection's secret (see the tag contract above) and every schema named in `relationalFilters` already exists. With `secretKmsKeyArn`, MDAA creates the data source after the project role's decrypt grant on that key.

**Subscription targets.** Each target binds one schema of its connection's database, so subscribing into several schemas needs one target each. The target type and form follow the connection: `RedshiftServerlessSubscriptionTargetType` with `workgroupName` for a workgroup, `RedshiftSubscriptionTargetType` with `clusterIdentifier` for a cluster. The provider is `Amazon SageMaker`, and the authorized principal is the project's Tooling environment (`datazone_env_<environmentId>`). A subscription target's schema must not be covered by one of the project's Redshift data sources on the same warehouse (same host, and same workgroup or cluster) (a filter without `schemaName` covers every schema of its database), or the data source would import subscribed views as the project's own assets. See also [Govern Amazon Redshift data across accounts with SageMaker Unified Studio](https://aws.amazon.com/blogs/big-data/govern-amazon-redshift-data-across-accounts-with-sagemaker-unified-studio/).

The manage-access role (`manageAccessRole`) defaults to the `lakeformation-settings` role (read from SSM at `/lakeformation-settings/datazone-manage-access-role-arn`), which MDAA's SMUS blueprint configurations also use. Enable `lakeformation-settings` `enableRedshiftManageAccess` in every account whose projects publish Redshift data sources or declare Redshift `subscriptionTargets`, since in a cross-account subscription the publishing account's role shares the data and the subscribing account's role consumes it; without it the project deploys, but grants fail when a subscription is approved. The manage-access role can decrypt only secrets under this account's KMS keys, so a connection secret under another account's key can't be used for subscriptions. Also needed outside this module: the target database exists, the manage-access role can create objects in it, the connection secret's database user is a superuser, and a provisioned cluster uses RA3 nodes.

**Deploy-time permissions and networking.** The CloudFormation execution role needs `datazone:ListEnvironments` to create a connection, `datazone:DeleteConnection` to update one, and `iam:PassRole` on the manage-access role to create or update a subscription target. A connection that reaches `READY` and a data source run that succeeds go through the Redshift Data API; they do not prove that query editors, notebooks or Glue jobs can reach the warehouse's private endpoint, which remains a VPC and security group prerequisite.

### Custom Names

SageMaker Unified Studio shows connections, data sources and subscription targets by name, so each can take an optional `nameOverride` that is used verbatim (no prefix, lowercasing or hash) instead of the name MDAA generates from the naming config and the entry key:

| Entry | Resource named | Constraint | Changing it |
|---|---|---|---|
| `connections.<key>.nameOverride` | Connection | 1-64 characters matching `^[\w][\w.-]*$` | Replaces the connection, which gets a new ID |
| `dataSources.<key>.nameOverride` on an `s3` entry | S3 connection | Same as a connection | Replaces the connection, which gets a new ID |
| `dataSources.<key>.nameOverride` on a `databaseName` or `redshift` entry | Data source | 1-256 characters | Renames it in place |
| `subscriptionTargets.<key>.nameOverride` | Subscription target | 1-256 characters | Renames it in place |

A value that breaks its constraint fails synth with an error naming the project and the entry; values unresolved at synth (SSM references) are not checked. A verbatim name loses the uniqueness MDAA naming provides, so you own it: two entries of the same resource type in one project with the same name fail synth (`s3` data sources count as connections), and names must also be unique across the domain where DataZone requires it. Two entries with the same key in `connections` and as an `s3` data source would generate the same connection name, and fail synth for the same reason. Connection replacement rules are under Replacement above.

### Metadata Form Types

Form and field names must be valid Smithy identifiers (letter or underscore first, then letters, digits, or underscores), and form names must be unique across the domain. Deleting a form type on stack teardown is best-effort: if DataZone rejects the delete (for example, because the form is still attached to assets), the form type is left in place. Existing deployments must redeploy the DataZone/SageMaker domain module before deploying a project with `metadataForms`, so that the domain grants form-type creation to the custom-resource role.

If this project is deployed in an account other than the one the DataZone domain lives in, point `domainConfigSSMParam` at the domain's config via a full ARN (rather than a plain parameter name); the ARN's account is taken as the domain's account automatically. This requires a SageMaker (V2) domain whose domain module -- including its associated-account stacks, not just the main domain stack -- has been redeployed since it gained cross-account `metadataForms` support, and this project's own account must already be listed in the domain module's `associatedAccounts` with `createFormTypeBridge: true` (the domain has no way to know a project will declare `metadataForms` otherwise, so this isn't the default). For such a project, the domain account's form-type bridge role is also added as an owner of this project. See [Security/Compliance Details](#securitycompliance-details) for what this grants.

### Glossaries

The glossary key is used verbatim as the DataZone glossary name, which must be unique across the domain, not just the project. A field's `glossaryId` may reference a declared glossary under the project's `glossaries` as `"<glossaryName>"`, or a declared term as `"<glossaryName>.<termName>"`, resolved to that glossary's deploy-time ID; or a literal, pre-existing glossary ID string, unchanged. On teardown, MDAA deletes the declared terms, then disables and deletes the glossary. Both deletes are best-effort: if DataZone rejects one, the resource is left in place and the stack update still succeeds. If a leftover glossary later blocks recreating one with the same name, delete the existing glossary directly in DataZone, or, if you are moving a glossary between projects, remove it from `glossaries` and deploy, then add it back. A glossary or term can't move between projects or domains: Update detects this and fails clearly rather than attempting an unsupported move. Existing deployments must redeploy the DataZone/SageMaker domain module before deploying a project with `glossaries`, so that the domain grants glossary creation to project owners.

A term's `description` is its short, business-facing definition; its `readme` is longer-form Markdown documentation (calculation methodology, data sources, usage guidelines, etc.), shown as the term's README in SageMaker Unified Studio. A term's `relatesTo` lists other declared terms it "is a type of" (DataZone's `termRelations.isA`), each a bare `"<termName>"` for a term in the same glossary or `"<glossaryName>.<termName>"` for a term in another glossary declared by the same project, up to 10 entries; SageMaker Unified Studio shows the inverse "Has Types" relationship on the related term automatically. A name resolves only against glossaries declared under this project; anything else must be a literal, pre-existing term ID, and a cycle of `relatesTo` references across declared terms fails synth with a clear error.

### Module Config Samples and Variants

Copy the contents of the relevant sample config below into the `./sagemaker-project.yaml` file referenced in the MDAA config snippet above.

#### Minimal Configuration

Deploys a single SageMaker project with a project profile. Start here for a basic SageMaker project within an existing domain.

[sample-config-minimal.yaml](sample_configs/sample-config-minimal.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/governance/sagemaker-project-app/sample_configs/sample-config-minimal.yaml"
```

#### Comprehensive Configuration

Covers both ON_CREATE and ON_DEMAND deployment modes, an on-demand DataLake environment, environment templates, project profiles with all options, and projects with full membership. Use this as a reference when you need full control over deployment modes, environment templates, data sources, and project membership.

[sample-config-comprehensive.yaml](sample_configs/sample-config-comprehensive.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/governance/sagemaker-project-app/sample_configs/sample-config-comprehensive.yaml"
```

The comprehensive sample's `SimpleForm` metadata form is factored out into its own file and pulled in via `!includeYaml`. This file must sit next to the module config (i.e. in the same directory as `sagemaker-project.yaml`) for the reference to resolve.

[simple-metadata-form.yaml](sample_configs/simple-metadata-form.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/governance/sagemaker-project-app/sample_configs/simple-metadata-form.yaml"
```

---

[Config Schema Docs](SCHEMA.md)
