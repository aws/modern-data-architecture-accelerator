# Construct Overview

The Neptune CDK L3 construct is used to deploy resources required for a secure Amazon Neptune graph database cluster on AWS.

***

## Deployed Resources

![neptune](docs/neptune.png)

* **Neptune KMS Key** - Customer-managed KMS key (with automatic rotation) used to encrypt the cluster storage at rest and the audit log group. The CloudWatch Logs service principal is granted use of the key, scoped to this account's log groups. Neptune uses the key through grants created for the calling principal, so no Neptune service-principal statement is needed.

* **Neptune DB Cluster** - An Amazon Neptune cluster with IAM database authentication enabled, storage encryption (via the KMS key), audit logging exported to CloudWatch Logs, configurable backup retention, deletion protection, a final snapshot on stack-driven deletion, and optional Serverless scaling (validated: `db.serverless` instances, ordered capacity bounds).

* **Neptune DB Instances** - One or more Neptune instances attached to the cluster, each optionally pinned to an availability zone, with configurable automatic minor version upgrades.

* **Neptune Cluster / Instance Parameter Groups** - Parameter groups enabling Neptune audit logging and any custom cluster/instance parameters (including optional query timeout). The family is derived from the engine version, or given explicitly when the version is resolved at deploy time.

* **Neptune Subnet Group** - DB subnet group built from the configured (private) subnet IDs.

* **VPC Security Group** - Security group restricting Neptune access to port 8182 from configured CIDR blocks and security groups only. No `0.0.0.0/0` ingress is permitted. Egress is denied except HTTPS to configured prefix lists, such as the S3 gateway endpoint used for bulk load and export.

* **CloudWatch Log Group** - KMS-encrypted log group receiving the Neptune audit log export, with 90-day retention by default (configurable).

* **Associated IAM Roles (optional)** - Externally-managed bulk-loader and export roles, referenced via `bulkLoaderRoleRefs` / `exportRoleRefs` and associated with the cluster. This construct does not create these roles or grant them S3/KMS access; they are created by the roles module and granted least-privilege bucket/KMS access by the datalake module, keeping the ordering `roles → datalake → neptune` and avoiding a circular dependency.

* **CloudWatch Alarms (optional)** - Alarms for Neptune metrics (CPU utilization, freeable memory, volume bytes used) with optional SNS notification.

* **SSM Parameters** - Cluster endpoint, reader endpoint, port, cluster ARN, IAM auth resource ARN (`neptune-db`), and KMS key ARN are published to SSM for loose coupling with other modules and workloads.
