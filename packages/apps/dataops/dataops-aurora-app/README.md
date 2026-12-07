# DataOps Aurora Module

Deploys compliant Aurora Serverless v2 clusters with enterprise security controls, automatic scaling, and DataOps project integration. Currently supports Aurora PostgreSQL, with Aurora MySQL support planned. Use this module for relational database workloads that need serverless scaling, high availability, and centralized access management.

## Deployed Resources (per cluster)

**Aurora Serverless v2 Cluster** - Writer instance with configurable reader instances and automatic capacity scaling

**KMS CMK (or project key)** - Customer-managed encryption key shared across all clusters in the module

**VPC Security Group** - Network access control with configurable ingress rules (or imported from DataOps project)

**IAM Role** - Enhanced Monitoring role for RDS performance insights at 60-second intervals

**Secrets Manager Secret** - Admin credentials with automatic password rotation on a configurable schedule

**DB Subnet Group** - Multi-AZ subnet placement for high availability and fault tolerance

**IAM Managed Policy** - Per-cluster access policy granting rds-db:connect, rds:DescribeDBClusters, and Secrets Manager access

**SSM Parameters** - Cluster endpoints, resource ID and secret name published for project integration and cross-module references (see [Published SSM Parameters](#published-ssm-parameters))

![DataOps Aurora Architecture](../../../constructs/L3/dataops/dataops-aurora-l3-construct/docs/dataops-aurora.png)

## Published SSM Parameters

Each cluster publishes these SSM parameters, each with a matching CloudFormation output and export. `<cluster>` is the cluster name from `postgresqlClusters`.

| Parameter | Value |
| --- | --- |
| `/<org>/<domain>/<module>/cluster/<cluster>/endpoint` | Writer (cluster) endpoint, as `host:port` |
| `/<org>/<domain>/<module>/cluster/<cluster>/reader-endpoint` | Reader endpoint, as `host:port` |
| `/<org>/<domain>/<module>/cluster/<cluster>/resource-id` | `DbClusterResourceId` (for example `cluster-ABCDEFGHIJKL01234`) |
| `/<org>/<domain>/<module>/cluster-secret/<cluster>/name` | Name of the admin credentials secret |

When `projectName` is set, each cluster also publishes these parameters under the project path:

| Parameter | Value |
| --- | --- |
| `/<org>/<domain>/<projectName>/aurora/endpoint/<cluster>` | Writer (cluster) endpoint, as `host:port` |
| `/<org>/<domain>/<projectName>/aurora/reader-endpoint/<cluster>` | Reader endpoint, as `host:port` |
| `/<org>/<domain>/<projectName>/aurora/resource-id/<cluster>` | `DbClusterResourceId` |

The reader endpoint balances connections across the cluster's Aurora Replicas, and sessions through it are read-only. By default this module deploys one reader instance. If a cluster has no Aurora Replicas (for example a new cluster with `numberOfReaders: 0`), the reader endpoint connects to the writer instance and accepts writes. A reader retained after lowering `numberOfReaders` keeps serving the reader endpoint until you delete it.

The resource ID is published even when `enableIamAuthentication` is `false`. Use it in a consumer's own IAM policy to grant `rds-db:connect` to a single database user, rather than every user on the cluster. This needs IAM database authentication on (the default) and the database user granted the `rds_iam` role (`GRANT rds_iam TO <db-user>;`). It does not narrow the module's own cluster access managed policy, which still grants `dbuser:<resource-id>/*` to the `dataAdminRoles` and `clusterAccessRoles`.

```yaml
# Example statement in a consumer's IAM policy
- Effect: Allow
  Action: rds-db:connect
  Resource: arn:<partition>:rds-db:<region>:<account>:dbuser:<value of resource-id>/<db-user>
```

## Related Modules

- [**DataOps Project**](../dataops-project-app/README.md) — Provides shared KMS key and security groups via `projectName` auto-wiring
- [**Roles**](../../governance/roles-app/README.md) — Creates IAM roles referenced by `dataAdminRoles` and `clusterAccessRoles`

## Security/Compliance Details

This module is designed in alignment with MDAA security/compliance principles and CDK Nag rulesets (AwsSolutions, NIST 800-53 R5, HIPAA Security, PCI DSS 3.2.1).

- **Encryption at Rest**: KMS CMK encryption enforced on all cluster storage. Single shared key for all clusters (project key or dedicated).
- **Encryption in Transit**: SSL-only connections enforced via Aurora cluster configuration.
- **Network Isolation**: VPC-bound deployment with security group controls. No public access. Non-default port required (port obfuscation).
- **Least Privilege**: Per-cluster IAM managed policy scoped to specific cluster ARN and secret ARN. rds-db:connect wildcards database user name only within the cluster resource ID.
- **Credential Management**: Automatic admin password rotation via Secrets Manager on a configurable schedule (default 30 days).
- **Monitoring**: Enhanced Monitoring at 60-second intervals. PostgreSQL log export to CloudWatch Logs enabled by default.
- **IAM Authentication**: Token-based database access via IAM enabled by default, eliminating long-lived database passwords for application access.
- **Data Protection**: Backup retention enforced (default 7 days). Removal policy set to RETAIN with snapshot on delete.

## Capacity and Readers

- **`minCapacity: 0`** lets the cluster scale to zero and auto-pause after `autoPauseSeconds` without connections (default 300), with or without readers. Auto-pause requires Aurora PostgreSQL 16.3, 15.7, 14.12, 13.15 or higher; other versions fail at synth.
- **`numberOfReaders: 0`** deploys the writer only. It also saves the reader's cost while the cluster is active, but there is no failover target: if the writer fails, Aurora has to replace it. Use it for non-production clusters.

The first connection to a paused cluster waits for it to resume, about 15 seconds, or 30 seconds or more after 24 hours paused. Set client connect timeouts above that and retry failed connections. RDS Data API calls and admin password rotation also resume the cluster. After more than 24 hours paused, a rotation can fail while the cluster resumes; check the rotation function's logs. `pg_cron` jobs don't run while it is paused, and RDS Proxy, logical replication and zero-ETL integrations keep it from pausing. See [Aurora Serverless v2 auto-pause](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html).

Reader instances are retained when they are removed from the stack. After lowering `numberOfReaders` on a deployed cluster, the removed reader keeps running, attached to the cluster and billed, until you delete it manually.

## Configuration

### MDAA Config

```yaml
domains:
  shared:
    environments:
      dev:
        modules:
          aurora:
            module_path: '@aws-mdaa/dataops-aurora'
            module_configs:
              - ./aurora.yaml
```

### Module Config Samples and Variants

#### Minimal Configuration

Deploys a single Aurora PostgreSQL cluster using the project KMS key with secure defaults. Use this as a starting point for simple workloads.

[sample-config-minimal.yaml](sample_configs/sample-config-minimal.yaml)

```yaml
--8<-- "target/docs/packages/apps/dataops/dataops-aurora-app/sample_configs/sample-config-minimal.yaml"
```

#### Comprehensive Configuration

Deploys multiple Aurora PostgreSQL clusters with custom scaling, multi-reader setup, a writer-only dev cluster that auto-pauses when idle, extended backup retention, Data API access, imported security group from project, and role-based access control.

[sample-config-comprehensive.yaml](sample_configs/sample-config-comprehensive.yaml)

```yaml
--8<-- "target/docs/packages/apps/dataops/dataops-aurora-app/sample_configs/sample-config-comprehensive.yaml"
```

#### No-Project Configuration

Deploys an Aurora PostgreSQL cluster without DataOps project integration, using a directly specified KMS key ARN. Use this when deploying Aurora clusters independently of a DataOps project.

[sample-config-noproject.yaml](sample_configs/sample-config-noproject.yaml)

```yaml
--8<-- "target/docs/packages/apps/dataops/dataops-aurora-app/sample_configs/sample-config-noproject.yaml"
```
