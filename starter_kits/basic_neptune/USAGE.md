# Usage

## Deployed Resources

Once deployed, you should see the following in your AWS account:

**Naming convention:** `<org>-<env>-<domain>-<module>-<resource>`

**SSM parameters:** `/<org>/<domain>/<module>/<resource-type>/<resource-name>/<attribute>`

The Neptune SSM parameters are namespaced by cluster name (this kit defines a single cluster named `primary`).

| Resource | Deployed Name / SSM Path | Config Reference |
|----------|--------------------------|------------------|
| Neptune Cluster Endpoint | `/<org>/analytics/neptune/neptune/primary/cluster-endpoint` | `clusters.primary` in [`neptune/neptune.yaml`](neptune/neptune.yaml) |
| Neptune Reader Endpoint | `/<org>/analytics/neptune/neptune/primary/reader-endpoint` | `clusters.primary` in [`neptune/neptune.yaml`](neptune/neptune.yaml) |
| Neptune Port | `/<org>/analytics/neptune/neptune/primary/port` | `clusters.primary` in [`neptune/neptune.yaml`](neptune/neptune.yaml) |
| Neptune Cluster ARN | `/<org>/analytics/neptune/neptune/primary/cluster-arn` | `clusters.primary` in [`neptune/neptune.yaml`](neptune/neptune.yaml) |
| Neptune IAM Auth Resource ARN | `/<org>/analytics/neptune/neptune/primary/iam-auth-resource-arn` | `clusters.primary` in [`neptune/neptune.yaml`](neptune/neptune.yaml) |
| IAM Role | `<org>-dev-analytics-roles-neptune-consumer`<br>`/<org>/analytics/generated-role/neptune-consumer/arn` | `generateRoles.neptune-consumer` in [`roles.yaml`](roles.yaml) |

## Post-Deployment Steps

### Connect to the Neptune Cluster

Neptune is VPC-bound and reachable only from within the VPC (or connected networks) on port **8182**:

1. From a client with network routing into the VPC (e.g. an EC2 instance, bastion, or VPN) whose source CIDR is within `client_ingress_cidr` in `mdaa.yaml`, look up the cluster endpoint:
   - `aws ssm get-parameter --name /<org>/analytics/neptune/neptune/primary/cluster-endpoint`
   - Use the reader endpoint (`.../reader-endpoint`) for read-only / load-balanced reads.
2. Connect over HTTPS on port 8182 (retrieve the port from `.../port` if customized), e.g. via the Gremlin/SPARQL HTTPS endpoints or the Neptune workbench.
3. Because the cluster has IAM database authentication enabled, sign your requests with SigV4. IAM policies granting `neptune-db:*` actions name the value of the `iam-auth-resource-arn` parameter followed by `/*`.

### Use the neptune-consumer Role

The `neptune-consumer` role's policy in [`roles.yaml`](roles.yaml) lets it read the Neptune SSM parameters and run read-only queries:

1. Assume the `<org>-dev-analytics-roles-neptune-consumer` role (via AWS CLI `sts assume-role` or console role switching).
2. Read the published parameters to discover the cluster endpoint, reader endpoint, port, and ARN:
   - `aws ssm get-parameter --name /<org>/analytics/neptune/neptune/primary/cluster-endpoint`
3. Use these values to configure downstream workloads (applications, notebooks, services) without hardcoding connection details.
4. After the first deploy, narrow the role's `neptune-db` resource from the account-wide wildcard to the `iam-auth-resource-arn` value followed by `/*`.
