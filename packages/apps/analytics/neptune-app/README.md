# Neptune

> **Note:** This documentation is also available in a rendered format [here](https://aws.github.io/modern-data-architecture-accelerator/packages/apps/analytics/neptune-app/index.html).

Deploys one or more secure, VPC-bound Amazon Neptune graph database clusters with KMS encryption, IAM database authentication, audit logging to CloudWatch, configurable instance topology, optional Serverless scaling, associated bulk-loader/export IAM roles, and CloudWatch alarms. Common scenarios include knowledge graphs, identity and entity resolution, fraud detection, network/IT topology analysis, and relationship-heavy data that is awkward to model relationally.

---

## Deployed Resources

For each named cluster in the `clusters` map, this module deploys and integrates the following resources:

**Neptune KMS Key** - Customer-managed key encrypting the cluster storage at rest, plus the audit log group.

**Neptune DB Cluster** - Amazon Neptune cluster with configurable backup retention, deletion protection, and optional Serverless scaling. A final snapshot is taken if CloudFormation ever deletes the cluster.

**Neptune DB Instances** - One instance per entry in the cluster's `instances` map, each with a configurable instance class and optional availability zone. Automatic minor version upgrades are on by default and can be disabled per cluster.

**Neptune Parameter Groups** - Cluster and instance parameter groups carrying the Neptune audit-logging parameter plus any custom parameters (including optional query timeout). The instance parameter group is shared by every instance in the cluster. The family is derived from `engineVersion`, or set with `parameterGroupFamily` when the version comes from SSM.

**Neptune Subnet Group** - DB subnet group built from the cluster's subnet IDs. Each cluster sets its own `vpcId` and `subnetIds`, so clusters can be placed in different networks.

**Neptune Security Group** - A VPC security group governing ingress to the cluster on port 8182. Egress is denied except HTTPS to any configured prefix lists.

**CloudWatch Log Group** - Log group receiving the Neptune audit log export, with 90-day retention by default (configurable via `auditLogRetentionDays`). The group is retained on stack deletion and its name is fixed by Neptune, so it must be deleted before redeploying a cluster with the same name.

**CloudWatch Alarms (optional)** - Alarms for CPU utilization, freeable memory, and volume bytes used, with optional SNS notification.

**SSM Parameters** - Cluster endpoint, reader endpoint, port, cluster ARN, and IAM auth resource ARN published for loose coupling with other modules and workloads. The IAM auth resource ARN is the `neptune-db` ARN that IAM policies granting `neptune-db:*` actions must name, followed by `/*`. Consumers read the parameters through their own IAM permissions. (The KMS key ARN is published by the KMS key construct.)

Externally-managed IAM roles (referenced via `bulkLoaderRoleRefs` / `exportRoleRefs`) are associated with the cluster for S3 bulk loading and export. These roles are created and granted bucket/KMS access outside this module (see [Security/Compliance Details](#securitycompliance-details)).

![neptune](../../../constructs/L3/analytics/neptune-l3-construct/docs/neptune.png)

---

## Related Modules

- [Roles](../../governance/roles-app/README.md) — Create the bulk-loader and export roles, and consumer roles with Neptune SSM read and `neptune-db` access
- [Data Lake](../../datalake/datalake-app/README.md) — Stage graph node/edge data in S3 for Neptune bulk loading
- [DataOps Project](../../dataops/dataops-project-app/README.md) — Build pipelines that transform source data into graph load files

---

## Security/Compliance Details

This module is designed in alignment with MDAA security/compliance principles and CDK nag rulesets. Additional review is recommended prior to production deployment, ensuring organization-specific compliance requirements are met.

- **Encryption at Rest**:
  - Cluster storage encrypted with a customer-managed KMS key (automatic rotation enabled)
  - Audit log group encrypted with the same customer-managed key
- **Encryption in Transit**:
  - Neptune endpoints require TLS (HTTPS on port 8182)
- **Authentication & Least Privilege**:
  - IAM database authentication enabled on the cluster
  - Bulk-loader and export roles are referenced (not created) by this module via `bulkLoaderRoleRefs` / `exportRoleRefs` and associated with the cluster. Create the roles with the [Roles](../../governance/roles-app/README.md) module and grant them least-privilege S3/KMS access to the load/export bucket via the [Data Lake](../../datalake/datalake-app/README.md) module's access policies. This keeps the module ordering `roles → datalake → neptune` and avoids the circular dependency that arises if Neptune both creates the role and consumes a datalake-managed bucket ARN.
- **Network Isolation**:
  - Each cluster is VPC-bound across its configured subnets
  - Security group permits ingress only from configured CIDR blocks/security groups on port 8182; no `0.0.0.0/0` ingress is permitted
  - Egress is denied by default. Bulk load and export reach S3 through an S3 gateway endpoint, which requires `securityGroup.egressPrefixListIds` to include the region's S3 prefix list. Without it, loader requests hang rather than fail
  - A newly associated bulk-loader role can take a few minutes to become usable; until then the loader reports `Couldn't find the aws credential for iam_role_arn`
- **Auditing & Operations**:
  - Neptune audit logging enabled and exported to a KMS-encrypted CloudWatch log group, with configurable retention (`auditLogRetentionDays`) to meet audit-record retention requirements
  - Deletion protection enabled by default, with a final snapshot on stack-driven deletion; configurable backup retention and maintenance window

---

## AWS Service Endpoints

The following VPC endpoints may be required if public AWS service endpoint connectivity is unavailable (e.g., private subnets without NAT gateway, firewalled environments, or PrivateLink-only architectures):

| AWS Service     | Endpoint Service Name         | Type      |
| --------------- | ----------------------------- | --------- |
| KMS             | `com.amazonaws.{region}.kms`  | Interface |
| CloudWatch Logs | `com.amazonaws.{region}.logs` | Interface |
| S3              | `com.amazonaws.{region}.s3`   | Gateway   |
| SNS             | `com.amazonaws.{region}.sns`  | Interface |
| SSM             | `com.amazonaws.{region}.ssm`  | Interface |

---

## Configuration

### MDAA Config

Add the following snippet to your mdaa.yaml under the `modules:` section of a domain/env in order to use this module:

```yaml
neptune: # Module Name can be customized
  module_path: '@aws-mdaa/neptune' # Must match module NPM package name
  module_configs:
    - ./neptune.yaml # Filename/path can be customized
```

### Module Config Samples and Variants

Copy the contents of the relevant sample config below into the `./neptune.yaml` file referenced in the MDAA config snippet above.

#### Minimal Configuration

Demonstrates the simplest valid configuration using only required properties: a single named cluster with one named instance, its VPC, and at least two subnets (in distinct AZs). Start here for a quick Neptune cluster before adding multi-instance placement, bulk loading, alarms, or Serverless scaling.

[sample-config-minimal.yaml](sample_configs/sample-config-minimal.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/analytics/neptune-app/sample_configs/sample-config-minimal.yaml"
```

#### Comprehensive Configuration

Deploys multiple named clusters in separate networks (a provisioned multi-instance cluster and a Serverless cluster) demonstrating backup/maintenance tuning, security-group ingress and S3 egress, associated bulk-loader and export role references, audit log retention, change-controlled minor upgrades, and CloudWatch alarms with SNS notification. Start here when evaluating all available options for a production-grade Neptune deployment.

[sample-config-comprehensive.yaml](sample_configs/sample-config-comprehensive.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/analytics/neptune-app/sample_configs/sample-config-comprehensive.yaml"
```

---

[Config Schema Docs](SCHEMA.md)
