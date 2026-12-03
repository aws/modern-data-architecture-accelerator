# Basic Neptune

A minimal, end-to-end MDAA deployment that stands up a secure, VPC-bound Amazon Neptune graph database cluster with IAM database authentication, KMS CMK encryption, audit logging, and deletion protection. Use this as a starting point before layering on multi-instance placement, bulk loading, alarms, or Serverless scaling.

> **[Deployment Instructions](#deployment)**

## Use Cases

- Knowledge graphs and semantic data models
- Identity and entity resolution across disparate datasets
- Fraud detection via relationship analysis
- Network and IT topology / dependency analysis
- Any relationship-heavy data that is awkward to model relationally

## Capabilities

- VPC-bound Neptune cluster with a single writer instance
- IAM database authentication (no password-based access)
- Storage encryption at rest with a customer-managed KMS key (automatic rotation)
- Neptune audit logging exported to a KMS-encrypted CloudWatch log group
- Deletion protection enabled by default
- Security group restricting ingress to port 8182 from a configured CIDR (no `0.0.0.0/0`)
- Cluster connection details published to SSM for loose coupling with other workloads
- A `neptune-consumer` IAM role that can read those SSM parameters and run read-only queries with IAM authentication

## Architecture

![Basic Neptune](docs/basic_neptune.png)

## Deployment

### Prerequisites and Predeployment

Neptune is a VPC-bound service, so this kit references existing networking rather than creating it. Before deploying you need:

- An existing **VPC**.
- At least **two subnets in distinct availability zones** for the DB subnet group.

Then:

1. Authenticate to your target AWS account and region. Ensure the authenticated role has permissions to deploy resources via CDK.
2. [Bootstrap CDK](../../PREDEPLOYMENT.md#single-account-bootstrap) in your target account and region.

Additional info: [PREDEPLOYMENT](../../PREDEPLOYMENT.md)

### Configure MDAA

1. Address all TODOs in [`mdaa.yaml`](mdaa.yaml), specifically:
   - Set `organization` to a globally unique name (used in all resource prefixes).
   - Set the `context` values `vpc_id`, `subnet_id_a`, and `subnet_id_b` for your environment.
   - Set `client_ingress_cidr` to the CIDR range of the clients that need to reach Neptune on port 8182.

2. Review the CDK Nag suppression in [`roles.yaml`](roles.yaml) and uncomment it before deploying.

### Deploy MDAA

Run the following from the starter kit directory (containing `mdaa.yaml`):

1. Optionally, run `npx @aws-mdaa/cli ls` to understand what stacks will be deployed.

2. Optionally, run `npx @aws-mdaa/cli synth` and review the produced templates.

3. Run `npx @aws-mdaa/cli deploy` to deploy all modules (roles, then neptune).

Additional info: [DEPLOYMENT](../../DEPLOYMENT.md)

## Next Steps

See [USAGE](USAGE.md) for post-deployment instructions.

## Modules Deployed

| Module | Purpose |
|--------|---------|
| `@aws-mdaa/roles` | Creates a `neptune-consumer` IAM role that can read the published Neptune SSM parameters and run read-only queries with IAM authentication. |
| `@aws-mdaa/neptune` | Deploys the VPC-bound Neptune cluster (IAM auth, KMS CMK encryption, audit logging, deletion protection, single instance). |

## Troubleshooting

1. **DB subnet group creation fails**: Neptune requires at least two subnets in **distinct availability zones**. If you supply fewer than two subnets, or two subnets in the same AZ, subnet group creation fails. Verify `subnet_id_a` and `subnet_id_b` in `mdaa.yaml` are in different AZs.

2. **VPC or subnets not found**: Deployment fails if the referenced `vpc_id`/`subnet_id_*` do not exist in the target account and region. Confirm the IDs and that you are deploying to the account/region that owns them.

3. **Clients cannot reach the cluster**: Neptune listens on port **8182** within the VPC. If clients time out connecting, ensure their source CIDR is within `client_ingress_cidr` in `mdaa.yaml`, and that the client has network routing into the VPC.

4. **Redeploying after deleting the stack fails on the audit log group**: the audit log group (`/aws/neptune/<cluster-identifier>/audit`) is retained when the stack is deleted, and its name is fixed by Neptune. Delete the retained log group, once its contents are no longer needed, before redeploying a cluster with the same name.
