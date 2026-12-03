/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { MdaaParamAndOutput } from '@aws-mdaa/construct'; //NOSONAR
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { MdaaSecurityGroup, MdaaSecurityGroupRuleProps } from '@aws-mdaa/ec2-constructs';
import { MdaaAlarm } from '@aws-mdaa/cloudwatch-constructs';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { Aws, RemovalPolicy, Token } from 'aws-cdk-lib';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as neptune from 'aws-cdk-lib/aws-neptune';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';

// --- Configuration Interfaces ---

/**
 * Optional Neptune Serverless scaling configuration. When provided, the cluster is
 * deployed in Serverless mode and scales between the configured capacity bounds.
 */
export interface ServerlessConfig {
  /**
   * Minimum Neptune Capacity Units (NCUs) the Serverless cluster scales down to.
   *
   * Use cases: Cost control for idle/low-traffic clusters; Serverless floor sizing
   *
   * AWS: Neptune Serverless ServerlessScalingConfiguration.MinCapacity (in NCUs)
   *
   * Validation: Required when serverless is set; 1-128 NCUs
   *
   * @minimum 1
   * @maximum 128
   */
  readonly minCapacity: number;
  /**
   * Maximum Neptune Capacity Units (NCUs) the Serverless cluster scales up to.
   *
   * Use cases: Burst capacity ceiling; Serverless cost cap
   *
   * AWS: Neptune Serverless ServerlessScalingConfiguration.MaxCapacity (in NCUs)
   *
   * Validation: Required when serverless is set; 1-128 NCUs and >= minCapacity
   *
   * @minimum 1
   * @maximum 128
   */
  readonly maxCapacity: number;
}

/**
 * Security-group ingress configuration for a Neptune cluster. Ingress is opened
 * on the Neptune port (8182) only; no `0.0.0.0/0` ingress is permitted.
 */
export interface SecurityGroupConfig {
  /**
   * IPv4 CIDR blocks permitted to reach the Neptune cluster on port 8182.
   *
   * Use cases: Allowing on-VPC subnets or peered networks to connect to Neptune
   *
   * AWS: EC2 security group ingress rules (TCP 8182) for the listed CIDRs
   *
   * Validation: Optional; each entry must be a valid IPv4 CIDR; `0.0.0.0/0` is not permitted
   */
  readonly ingressCidrBlocks?: string[];
  /**
   * Security group IDs permitted to reach the Neptune cluster on port 8182.
   *
   * Use cases: Allowing application/Lambda/Glue security groups to connect to Neptune
   *
   * AWS: EC2 security group ingress rules (TCP 8182) sourced from the listed security groups
   *
   * Validation: Optional; each entry must be a valid security group ID (sg-...)
   */
  readonly ingressSecurityGroupIds?: string[];
  /**
   * Managed prefix list IDs the cluster may reach on HTTPS (443). Egress is otherwise denied.
   *
   * Use cases: Neptune bulk load from, and export to, S3 through an S3 gateway VPC endpoint
   * (supply the region's `com.amazonaws.<region>.s3` prefix list ID)
   *
   * AWS: EC2 security group egress rules (TCP 443) to the listed prefix lists
   *
   * Validation: Optional; each entry must be a valid managed prefix list ID (pl-...)
   */
  readonly egressPrefixListIds?: string[];
}

/**
 * Optional CloudWatch alarm thresholds for a Neptune cluster. An alarm is created
 * only for a metric whose threshold is provided (CPU utilization defaults to 80%).
 */
export interface AlarmConfig {
  /**
   * SNS topic ARN notified when any created alarm enters the ALARM state.
   *
   * Use cases: Operational alerting; Paging/notification integration
   *
   * AWS: CloudWatch alarm action referencing the SNS topic
   *
   * Validation: Optional; must be a valid SNS topic ARN if provided
   */
  readonly snsTopicArn?: string;
  /**
   * CPU utilization percentage above which the CPU alarm fires. Defaults to 80.
   *
   * Use cases: Detecting sustained compute pressure on the cluster
   *
   * AWS: CloudWatch alarm on AWS/Neptune CPUUtilization (percent)
   *
   * Validation: Optional; 0-100; defaults to 80 when omitted
   *
   * @minimum 0
   * @maximum 100
   */
  readonly cpuUtilizationThreshold?: number;
  /**
   * Freeable memory in bytes below which the memory alarm fires. When omitted, no
   * freeable-memory alarm is created.
   *
   * Use cases: Detecting memory pressure that can degrade query performance
   *
   * AWS: CloudWatch alarm on AWS/Neptune FreeableMemory (bytes)
   *
   * Validation: Optional; positive number of bytes; no alarm created when omitted
   *
   * @minimum 1
   */
  readonly freeableMemoryThreshold?: number;
  /**
   * Volume bytes used above which the storage alarm fires. When omitted, no
   * volume-bytes-used alarm is created.
   *
   * Use cases: Detecting unexpected storage growth
   *
   * AWS: CloudWatch alarm on AWS/Neptune VolumeBytesUsed (bytes)
   *
   * Validation: Optional; positive number of bytes; no alarm created when omitted
   *
   * @minimum 1
   */
  readonly volumeBytesUsedThreshold?: number;
}

/**
 * Configuration for a single Neptune DB instance within a cluster. Instances are
 * supplied as a named map on the owning cluster (the map key is the logical instance name).
 */
export interface InstanceConfig {
  /**
   * The Neptune DB instance class (compute/memory sizing) for this instance.
   *
   * Use cases: Performance sizing; Cost optimization; Provisioned (non-Serverless) instances
   *
   * AWS: Neptune DBInstance DBInstanceClass (e.g. db.r6g.large)
   *
   * Validation: Required; must be a Neptune-supported instance class
   */
  readonly instanceClass: string;
  /**
   * Availability zone in which to place this instance. When omitted, CloudFormation
   * places the instance in an AZ covered by the cluster's DB subnet group.
   *
   * Use cases: Pinning a reader to a specific AZ for locality
   *
   * AWS: Neptune DBInstance AvailabilityZone
   *
   * Validation: Optional; must be an AZ covered by the configured subnets, else deployment fails
   */
  readonly availabilityZone?: string;
}

/**
 * Configuration for a single Neptune DB cluster. Clusters are supplied as a named
 * map at the top level (the map key is the logical cluster name).
 */
export interface ClusterConfig {
  /**
   * The Neptune engine version for the cluster. The parameter-group family
   * (e.g. neptune1.3) is derived from this value.
   *
   * Use cases: Pinning the Neptune engine version; Controlling parameter-group family
   *
   * AWS: Neptune DBCluster EngineVersion
   *
   * Validation: Required; must be a supported Neptune engine version string (e.g. '1.3.2.1').
   * When supplied as an SSM reference, parameterGroupFamily must also be set
   */
  readonly engineVersion: string;
  /**
   * The Neptune parameter-group family (e.g. neptune1.3). Derived from engineVersion when omitted.
   *
   * Use cases: Supplying engineVersion from SSM, where the family cannot be derived at synth time
   *
   * AWS: Neptune DBClusterParameterGroup / DBParameterGroup Family
   *
   * Validation: Optional; must match `neptune<major>.<minor>` and agree with a literal engineVersion;
   * required when engineVersion is an SSM reference
   *
   * @pattern ^neptune\d+\.\d+$
   */
  readonly parameterGroupFamily?: string;
  /**
   * The named map of DB instances to create in this cluster (map key is the instance name).
   *
   * Use cases: Single-writer clusters; Adding read-replica instances
   *
   * AWS: One Neptune DBInstance per map entry, attached to this cluster
   *
   * Validation: Required; at least one instance
   *
   * @minProperties 1
   */
  readonly instances: { [instanceName: string]: InstanceConfig };
  /**
   * The VPC into which this cluster is deployed.
   *
   * Use cases: Network isolation of the cluster; Placing clusters in different networks
   *
   * AWS: VPC used to attach the cluster's Neptune security group
   *
   * Validation: Required; valid VPC ID or ssm: reference
   */
  readonly vpcId: string;
  /**
   * Subnet IDs (at least two, in distinct AZs) for this cluster's DB subnet group.
   *
   * Use cases: Multi-AZ placement of Neptune instances
   *
   * AWS: Neptune DBSubnetGroup SubnetIds
   *
   * Validation: Required; at least two subnets in distinct AZs
   *
   * @minItems 2
   */
  readonly subnetIds: string[];
  /**
   * Number of days automated backups are retained. Defaults to 7.
   *
   * Use cases: Meeting backup/retention requirements; Point-in-time recovery window
   *
   * AWS: Neptune DBCluster BackupRetentionPeriod (days)
   *
   * Validation: Optional; 1-35; defaults to 7 when omitted
   *
   * @minimum 1
   * @maximum 35
   */
  readonly backupRetentionDays?: number;
  /**
   * Weekly maintenance window (UTC) in `ddd:hh24:mi-ddd:hh24:mi` format.
   *
   * Use cases: Scheduling engine maintenance during low-traffic windows
   *
   * AWS: Neptune DBCluster PreferredMaintenanceWindow
   *
   * Validation: Optional; must match the AWS maintenance-window format
   *
   * @pattern ^(mon|tue|wed|thu|fri|sat|sun):\d{2}:\d{2}-(mon|tue|wed|thu|fri|sat|sun):\d{2}:\d{2}$
   */
  readonly preferredMaintenanceWindow?: string;
  /**
   * Whether deletion protection is enabled on the cluster. Defaults to true.
   *
   * Use cases: Preventing accidental cluster deletion in production
   *
   * AWS: Neptune DBCluster DeletionProtection
   *
   * Validation: Optional; defaults to true when omitted
   */
  readonly deletionProtection?: boolean;
  /**
   * Whether instances receive automatic minor engine upgrades during the maintenance window.
   * Defaults to true.
   *
   * Use cases: Disabling automatic upgrades where engine changes go through change control
   *
   * AWS: Neptune DBInstance AutoMinorVersionUpgrade
   *
   * Validation: Optional; defaults to true when omitted
   */
  readonly autoMinorVersionUpgrade?: boolean;
  /**
   * Number of days the Neptune audit log is retained in CloudWatch Logs. Defaults to 90.
   *
   * Use cases: Meeting audit-record retention requirements (e.g. NIST SP 800-53 AU-11)
   *
   * AWS: CloudWatch Logs log group RetentionInDays
   *
   * Validation: Optional; must be a CloudWatch Logs retention value (e.g. 90, 180, 365, 400, 731, 1827, 3653);
   * the config schema enumerates the accepted values
   */
  readonly auditLogRetentionDays?: logs.RetentionDays;
  /**
   * Optional Neptune Serverless scaling configuration. When provided, the cluster
   * is deployed with Serverless scaling between the configured NCU bounds.
   *
   * Use cases: Auto-scaling variable workloads; Cost optimization for spiky traffic
   *
   * AWS: Neptune DBCluster ServerlessScalingConfiguration
   *
   * Validation: Optional; when set, every instance class must be db.serverless and minCapacity <= maxCapacity
   */
  readonly serverless?: ServerlessConfig;
  /**
   * Additional Neptune cluster parameters (verbatim Neptune parameter names/values)
   * merged with the audit-logging parameter into this cluster's parameter group.
   *
   * Use cases: Tuning cluster-level Neptune parameters (e.g. neptune_streams)
   *
   * AWS: Neptune DBClusterParameterGroup Parameters (native Neptune parameter names)
   *
   * Validation: Optional; keys/values must be valid Neptune cluster parameters. neptune_enable_audit_log
   * cannot be overridden: audit logging is always enabled, and any value other than "1" fails synth.
   */
  readonly clusterParameters?: { [key: string]: string };
  /**
   * Neptune instance parameters (verbatim Neptune parameter names/values) applied to
   * every instance in the cluster through the cluster's shared instance parameter group.
   *
   * Use cases: Tuning instance-level Neptune parameters
   *
   * AWS: Neptune DBParameterGroup Parameters (native Neptune parameter names)
   *
   * Validation: Optional; keys/values must be valid Neptune instance parameters
   */
  readonly instanceParameters?: { [key: string]: string };
  /**
   * Neptune query timeout in milliseconds, applied via the cluster parameter group.
   *
   * Use cases: Bounding long-running Gremlin/SPARQL query execution
   *
   * AWS: Neptune cluster parameter neptune_query_timeout (milliseconds)
   *
   * Validation: Optional; positive integer (milliseconds)
   *
   * @minimum 1
   */
  readonly queryTimeoutMs?: number;
  /**
   * Security-group ingress configuration for this cluster (port 8182 only).
   *
   * Use cases: Controlling which CIDRs/security groups can reach the cluster
   *
   * AWS: EC2 security group with ingress rules on TCP 8182
   *
   * Validation: Optional; no `0.0.0.0/0` ingress permitted
   */
  readonly securityGroup?: SecurityGroupConfig;
  /**
   * References to externally-managed IAM roles associated with the cluster for
   * bulk loading data from S3 (Neptune load API). The roles are created and granted
   * bucket/KMS access outside this module (e.g. by the roles + datalake modules) to
   * avoid a circular dependency; this module only associates them with the cluster.
   *
   * Use cases: Neptune bulk load from an MDAA-managed S3 bucket
   *
   * AWS: Neptune DBCluster AssociatedRoles (role ARNs)
   *
   * Validation: Optional; each ref must resolve to a role assumable by Neptune (rds.amazonaws.com)
   */
  readonly bulkLoaderRoleRefs?: MdaaRoleRef[];
  /**
   * References to externally-managed IAM roles associated with the cluster for
   * exporting Neptune data to S3. As with bulk-loader roles, these are managed
   * outside this module and only associated with the cluster here.
   *
   * Use cases: Neptune export to an MDAA-managed S3 bucket
   *
   * AWS: Neptune DBCluster AssociatedRoles (role ARNs)
   *
   * Validation: Optional; each ref must resolve to a role assumable by Neptune (rds.amazonaws.com)
   */
  readonly exportRoleRefs?: MdaaRoleRef[];
  /**
   * Optional CloudWatch alarm thresholds for this cluster.
   *
   * Use cases: Operational monitoring and alerting
   *
   * AWS: CloudWatch alarms on AWS/Neptune metrics
   *
   * Validation: Optional
   */
  readonly alarms?: AlarmConfig;
}

// --- Construct Props ---

export interface NeptuneL3ConstructProps extends MdaaL3ConstructProps {
  /**
   * The named map of Neptune clusters to create (map key is the cluster name).
   *
   * Use cases: Deploying one or more independent Neptune clusters from one module
   *
   * AWS: One Neptune DBCluster (plus instances/parameter groups/etc.) per map entry
   *
   * Validation: Required; at least one cluster
   *
   * @minProperties 1
   */
  readonly clusters: { [clusterName: string]: ClusterConfig };
}

// The port on which Neptune accepts Gremlin/SPARQL/openCypher connections.
const NEPTUNE_PORT = 8182;
// Egress to S3 (bulk load/export) uses HTTPS.
const HTTPS_PORT = 443;

// Neptune cluster/instance identifiers: max 63 chars, no consecutive hyphens.
const IDENTIFIER_LENGTH = 63;
const IDENTIFIER_REGEX = /^[a-zA-Z](?:-?[a-zA-Z0-9]){0,62}$/;

const PARAMETER_GROUP_FAMILY_REGEX = /^neptune\d+\.\d+$/;

/**
 * Resolves the Neptune DB parameter group family (e.g. 'neptune1.3', 'neptune1.4') for a
 * cluster. The family is the major.minor of the engine version prefixed with 'neptune'.
 * An explicit parameterGroupFamily takes precedence and must agree with a literal engine
 * version. An unresolved (token) engine version cannot be inspected at synth time, so the
 * family must then be given explicitly rather than guessed.
 */
function resolveParameterGroupFamily(clusterName: string, clusterConfig: ClusterConfig): string {
  const { engineVersion, parameterGroupFamily } = clusterConfig;

  if (parameterGroupFamily !== undefined && !Token.isUnresolved(parameterGroupFamily)) {
    if (!PARAMETER_GROUP_FAMILY_REGEX.test(parameterGroupFamily)) {
      throw new Error(
        `Neptune cluster '${clusterName}' parameterGroupFamily '${parameterGroupFamily}' is not valid (expected e.g. 'neptune1.3').`,
      );
    }
  }

  if (Token.isUnresolved(engineVersion)) {
    if (parameterGroupFamily === undefined) {
      throw new Error(
        `Neptune cluster '${clusterName}' engineVersion is resolved at deploy time, so its parameter-group family ` +
          `cannot be derived. Set parameterGroupFamily (e.g. 'neptune1.3') to match the referenced version.`,
      );
    }
    return parameterGroupFamily;
  }

  const match = /^(\d+)\.(\d+)\./.exec(engineVersion);
  if (!match) {
    throw new Error(
      `Neptune engineVersion '${engineVersion}' is not a recognized version string (expected e.g. '1.3.2.1').`,
    );
  }
  const derivedFamily = `neptune${match[1]}.${match[2]}`;

  if (
    parameterGroupFamily !== undefined &&
    !Token.isUnresolved(parameterGroupFamily) &&
    parameterGroupFamily !== derivedFamily
  ) {
    throw new Error(
      `Neptune cluster '${clusterName}' parameterGroupFamily '${parameterGroupFamily}' does not match ` +
        `engineVersion '${engineVersion}' (expected '${derivedFamily}').`,
    );
  }
  return parameterGroupFamily ?? derivedFamily;
}

// Default audit log retention, in days, when auditLogRetentionDays is omitted.
const DEFAULT_AUDIT_LOG_RETENTION_DAYS = logs.RetentionDays.THREE_MONTHS;

/**
 * Validates an audit log retention period against the values CloudWatch Logs accepts.
 */
function resolveAuditLogRetention(clusterName: string, retentionDays?: logs.RetentionDays): logs.RetentionDays {
  if (retentionDays === undefined) {
    return DEFAULT_AUDIT_LOG_RETENTION_DAYS;
  }
  const allowed = Object.values(logs.RetentionDays).filter((v): v is number => typeof v === 'number');
  if (!allowed.includes(retentionDays)) {
    throw new Error(
      `Neptune cluster '${clusterName}' auditLogRetentionDays ${retentionDays} is not a CloudWatch Logs retention value ` +
        `(allowed: ${allowed.join(', ')}).`,
    );
  }
  return retentionDays;
}

/**
 * Validates Serverless configuration: capacity bounds must be positive and ordered, and every
 * instance must use the db.serverless class, which Neptune requires for Serverless scaling.
 */
function assertValidServerless(clusterName: string, clusterConfig: ClusterConfig): void {
  const serverless = clusterConfig.serverless;
  if (!serverless) {
    return;
  }
  if (serverless.minCapacity <= 0 || serverless.maxCapacity <= 0) {
    throw new Error(`Neptune cluster '${clusterName}' serverless capacities must be positive.`);
  }
  if (serverless.minCapacity > serverless.maxCapacity) {
    throw new Error(
      `Neptune cluster '${clusterName}' serverless minCapacity (${serverless.minCapacity}) exceeds maxCapacity (${serverless.maxCapacity}).`,
    );
  }
  for (const [instanceName, instanceConfig] of Object.entries(clusterConfig.instances)) {
    if (!Token.isUnresolved(instanceConfig.instanceClass) && instanceConfig.instanceClass !== 'db.serverless') {
      throw new Error(
        `Neptune cluster '${clusterName}' uses Serverless scaling, but instance '${instanceName}' has class ` +
          `'${instanceConfig.instanceClass}'. Serverless clusters require instanceClass 'db.serverless'.`,
      );
    }
  }
}

// Neptune cluster parameter that turns on audit logging; always forced to '1'.
const AUDIT_LOG_PARAMETER = 'neptune_enable_audit_log';

// Unrestricted ingress CIDRs. The module documents that these are not permitted;
// this list lets that control be enforced in code rather than relying solely on
// CDK Nag (AwsSolutions-EC23) firing at synth time.
const OPEN_CIDRS = new Set(['0.0.0.0/0', '::/0']);

/**
 * Rejects unrestricted ingress CIDRs for a cluster's Neptune security group.
 * Unresolved (token) CIDRs cannot be inspected at synth time and are passed
 * through; CDK Nag remains the backstop for those.
 */
function assertNotOpenCidr(cidr: string, clusterName: string): void {
  if (Token.isUnresolved(cidr)) {
    return;
  }
  if (OPEN_CIDRS.has(cidr.trim())) {
    throw new Error(
      `Neptune cluster '${clusterName}' securityGroup.ingressCidrBlocks contains unrestricted CIDR '${cidr}'. ` +
        `Unrestricted ingress is not permitted on port ${NEPTUNE_PORT}; specify the CIDR ranges of the clients that need access.`,
    );
  }
}

/**
 * The set of resources created for a single named Neptune cluster.
 */
export interface NeptuneClusterResources {
  readonly kmsKey: kms.IKey;
  readonly logGroup: logs.ILogGroup;
  readonly clusterParameterGroup: neptune.CfnDBClusterParameterGroup;
  readonly instanceParameterGroup: neptune.CfnDBParameterGroup;
  readonly subnetGroup: neptune.CfnDBSubnetGroup;
  readonly securityGroup: ec2.ISecurityGroup;
  readonly cluster: neptune.CfnDBCluster;
  readonly instances: neptune.CfnDBInstance[];
}

// --- L3 Construct ---

export class NeptuneL3Construct extends MdaaL3Construct {
  protected readonly props: NeptuneL3ConstructProps;
  /** The resources created per named cluster, keyed by the configured cluster name. */
  public readonly clusters: { [clusterName: string]: NeptuneClusterResources };

  constructor(scope: Construct, id: string, props: NeptuneL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    this.clusters = {};
    for (const [clusterName, clusterConfig] of Object.entries(props.clusters)) {
      this.clusters[clusterName] = this.createClusterResources(clusterName, clusterConfig);
    }
  }

  /**
   * Generates a Neptune-safe resource identifier. Neptune cluster/instance identifiers must
   * match `^[a-zA-Z]{1}(?:-?[a-zA-Z0-9]){0,62}$` (max 63 chars, no consecutive hyphens).
   * MDAA naming truncates to maxLength by appending a `-<hash>` suffix, which can land the
   * truncation boundary on a hyphen and produce a double hyphen. Collapse any such runs and
   * validate against the service pattern, mirroring the L2 RDS/DMS sanitization approach.
   */
  private neptuneResourceName(suffix: string): string {
    const nameOfRightLength = this.baseprops.naming
      .withResourceType(MdaaResourceType.RDS_CLUSTER)
      .resourceName(suffix, IDENTIFIER_LENGTH);
    const sanitizedName = nameOfRightLength.replace(/-+/g, '-');
    if (!IDENTIFIER_REGEX.test(sanitizedName)) {
      throw new Error(
        `Unable to sanitize Neptune resource identifier: ${nameOfRightLength}. ` +
          `Cluster and instance names may contain only letters, digits and hyphens.`,
      );
    }
    return sanitizedName;
  }

  /**
   * Creates all resources for a single named cluster: KMS key, parameter groups,
   * log group, subnet group, security group, the cluster, its instances, alarms,
   * and published SSM parameters.
   */
  private createClusterResources(clusterName: string, clusterConfig: ClusterConfig): NeptuneClusterResources {
    const parameterGroupFamily = resolveParameterGroupFamily(clusterName, clusterConfig);
    assertValidServerless(clusterName, clusterConfig);

    // Resolve the concrete DB cluster identifier up front so the audit log
    // group can be created at the exact name Neptune exports to.
    const clusterIdentifier = this.neptuneResourceName(`${clusterName}-cluster`);

    const auditLogGroupName = `/aws/neptune/${clusterIdentifier}/audit`;
    const kmsKey = this.createKmsKey(clusterName, auditLogGroupName);
    const clusterParameterGroup = this.createClusterParameterGroup(clusterName, clusterConfig, parameterGroupFamily);
    const instanceParameterGroup = this.createInstanceParameterGroup(clusterName, clusterConfig, parameterGroupFamily);
    const logGroup = this.createLogGroup(clusterName, clusterConfig, auditLogGroupName, kmsKey);
    const subnetGroup = this.createSubnetGroup(clusterName, clusterConfig);
    const securityGroup = this.createSecurityGroup(clusterName, clusterConfig);
    const cluster = this.createCluster(
      clusterName,
      clusterIdentifier,
      clusterConfig,
      kmsKey,
      subnetGroup,
      securityGroup,
      clusterParameterGroup,
    );
    // Neptune only writes to the pre-created (CMK-encrypted) audit log group if
    // it exists before the cluster starts exporting; enforce that ordering.
    cluster.node.addDependency(logGroup);
    const instances = this.createInstances(clusterName, clusterConfig, cluster, instanceParameterGroup);
    this.createAlarms(clusterName, clusterConfig, cluster);
    this.publishSsmParameters(clusterName, clusterIdentifier, cluster);

    return {
      kmsKey,
      logGroup,
      clusterParameterGroup,
      instanceParameterGroup,
      subnetGroup,
      securityGroup,
      cluster,
      instances,
    };
  }

  /**
   * Creates a compliant MDAA KMS Customer Managed Key (rotation enabled,
   * RETAIN removal policy, SSM params/outputs published) and grants the
   * CloudWatch Logs service principal use of it for this cluster's audit log group only.
   *
   * Neptune storage encryption needs no service-principal statement: Neptune uses the
   * key through grants created on behalf of the calling principal, which the key's
   * account-root statement delegates to IAM. This matches the Aurora module.
   */
  private createKmsKey(clusterName: string, auditLogGroupName: string): kms.IKey {
    const key = new MdaaKmsKey(this, `neptune-key-${clusterName}`, {
      alias: `neptune-${clusterName}`,
      naming: this.props.naming,
      description: `KMS key for Neptune storage encryption (${clusterName})`,
    });

    // Grant the CloudWatch Logs service principal use of the key so the audit
    // log group can be encrypted. The key is dedicated to one cluster, so the
    // encryption context is pinned to that cluster's audit log group.
    key.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchLogsServicePrincipal',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal(`logs.${Aws.REGION}.${Aws.URL_SUFFIX}`)],
        actions: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'],
        resources: ['*'],
        conditions: {
          ArnEquals: {
            'kms:EncryptionContext:aws:logs:arn': `arn:${Aws.PARTITION}:logs:${Aws.REGION}:${Aws.ACCOUNT_ID}:log-group:${auditLogGroupName}`,
          },
        },
      }),
    );

    return key;
  }

  /**
   * Creates a Neptune DB cluster parameter group with audit logging enabled,
   * custom cluster parameters, and optional query timeout.
   */
  private createClusterParameterGroup(
    clusterName: string,
    clusterConfig: ClusterConfig,
    parameterGroupFamily: string,
  ): neptune.CfnDBClusterParameterGroup {
    const { org, domain, env } = this.baseprops.naming.props;

    // Audit logging is a compliance control (NIST AU family): it is applied LAST so the generic
    // clusterParameters map cannot switch it off, and an attempt to do so fails synth loudly
    // rather than being silently ignored.
    const auditOverride = clusterConfig.clusterParameters?.[AUDIT_LOG_PARAMETER];
    if (auditOverride !== undefined && auditOverride !== '1') {
      throw new Error(
        `Neptune cluster '${clusterName}' clusterParameters cannot set ${AUDIT_LOG_PARAMETER} ` +
          `(got '${auditOverride}'): audit logging is always enabled by this module.`,
      );
    }
    const parameters: Record<string, string> = {
      ...clusterConfig.clusterParameters,
      [AUDIT_LOG_PARAMETER]: '1',
    };

    if (clusterConfig.queryTimeoutMs) {
      parameters.neptune_query_timeout = String(clusterConfig.queryTimeoutMs);
    }

    return new neptune.CfnDBClusterParameterGroup(this, `ClusterParameterGroup-${clusterName}`, {
      family: parameterGroupFamily,
      description: `Neptune cluster parameter group for ${org}/${domain}/${env} (${clusterName})`,
      name: this.baseprops.naming
        .withResourceType(MdaaResourceType.RDS_CLUSTER)
        .resourceName(`${clusterName}-cluster-params`),
      parameters,
    });
  }

  /**
   * Creates the Neptune DB instance parameter group shared by every instance in the
   * cluster, carrying the cluster's instanceParameters.
   */
  private createInstanceParameterGroup(
    clusterName: string,
    clusterConfig: ClusterConfig,
    parameterGroupFamily: string,
  ): neptune.CfnDBParameterGroup {
    const { org, domain, env } = this.baseprops.naming.props;

    const parameters: Record<string, string> = { ...clusterConfig.instanceParameters };

    return new neptune.CfnDBParameterGroup(this, `InstanceParameterGroup-${clusterName}`, {
      family: parameterGroupFamily,
      description: `Neptune instance parameter group for ${org}/${domain}/${env} (${clusterName})`,
      name: this.baseprops.naming
        .withResourceType(MdaaResourceType.RDS_CLUSTER)
        .resourceName(`${clusterName}-instance-params`),
      parameters,
    });
  }

  /**
   * Creates the CloudWatch Log group that receives the Neptune audit log export,
   * with CMK encryption and a configurable retention (90 days by default).
   *
   * Neptune exports audit logs to a fixed, service-defined group name
   * (`/aws/neptune/<cluster-identifier>/audit`) and will reuse a pre-existing
   * group of that name rather than creating its own (unencrypted, never-expire)
   * one. The group name is therefore dictated by Neptune, so we cannot use
   * MdaaLogGroup here (it injects the org/env/domain/module naming prefix). We
   * create a raw LogGroup at the exact name and apply RETAIN + CMK encryption +
   * a retention policy, then publish the SSM param/output for discovery. No nag
   * suppression is needed: the group is CMK-encrypted and has a finite retention,
   * so the encryption and retention rules are satisfied outright.
   *
   * Because the group is retained and its name is fixed by Neptune, redeploying a
   * cluster under the same identifier after deleting its stack fails until the
   * retained group is deleted or imported.
   */
  private createLogGroup(
    clusterName: string,
    clusterConfig: ClusterConfig,
    auditLogGroupName: string,
    kmsKey: kms.IKey,
  ): logs.ILogGroup {
    const logGroup = new logs.LogGroup(this, `neptune-audit-log-group-${clusterName}`, {
      logGroupName: auditLogGroupName,
      encryptionKey: kmsKey,
      retention: resolveAuditLogRetention(clusterName, clusterConfig.auditLogRetentionDays),
      removalPolicy: RemovalPolicy.RETAIN,
    });

    new MdaaParamAndOutput(
      this,
      {
        resourceType: 'neptune',
        resourceId: clusterName,
        name: 'audit-log-group',
        value: logGroup.logGroupName,
        naming: this.props.naming,
      },
      this.scope,
    );

    return logGroup;
  }

  /**
   * Creates a Neptune DB subnet group using the cluster's subnet IDs.
   * Applies MDAA naming conventions and includes org/domain/env in the description.
   */
  private createSubnetGroup(clusterName: string, clusterConfig: ClusterConfig): neptune.CfnDBSubnetGroup {
    const { org, domain, env } = this.baseprops.naming.props;

    return new neptune.CfnDBSubnetGroup(this, `SubnetGroup-${clusterName}`, {
      dbSubnetGroupName: this.baseprops.naming
        .withResourceType(MdaaResourceType.RDS_CLUSTER)
        .resourceName(`${clusterName}-subnet-group`),
      dbSubnetGroupDescription: `Neptune DB subnet group for ${org}/${domain}/${env} (${clusterName})`,
      subnetIds: clusterConfig.subnetIds,
    });
  }

  /**
   * Creates a compliant MDAA VPC security group for the cluster with port 8182
   * ingress rules for the configured CIDR blocks and security group IDs.
   * No 0.0.0.0/0 ingress is allowed. Egress is denied except HTTPS to any
   * configured prefix lists (e.g. the S3 gateway endpoint for bulk load/export).
   */
  private createSecurityGroup(clusterName: string, clusterConfig: ClusterConfig): ec2.ISecurityGroup {
    // Reference the VPC by attributes rather than a context lookup so the
    // construct synthesizes deterministically (no account/region credentials
    // or cached context required). Only the VPC ID is needed to attach a
    // security group; a static dummy AZ satisfies fromVpcAttributes validation
    // without triggering an availability-zones context lookup.
    const vpc = ec2.Vpc.fromVpcAttributes(this, `Vpc-${clusterName}`, {
      vpcId: clusterConfig.vpcId,
      availabilityZones: ['dummy-az'],
    });

    const ingressRules: MdaaSecurityGroupRuleProps = {
      ipv4: clusterConfig.securityGroup?.ingressCidrBlocks?.map(cidr => {
        assertNotOpenCidr(cidr, clusterName);
        return {
          cidr,
          port: NEPTUNE_PORT,
          protocol: ec2.Protocol.TCP,
          description: `Allow Neptune access from ${cidr}`,
        };
      }),
      sg: clusterConfig.securityGroup?.ingressSecurityGroupIds?.map(sgId => {
        return {
          sgId,
          port: NEPTUNE_PORT,
          protocol: ec2.Protocol.TCP,
          description: `Allow Neptune access from ${sgId}`,
        };
      }),
    };

    const egressRules: MdaaSecurityGroupRuleProps = {
      prefixList: clusterConfig.securityGroup?.egressPrefixListIds?.map(prefixList => {
        return {
          prefixList,
          port: HTTPS_PORT,
          protocol: ec2.Protocol.TCP,
          description: `Allow HTTPS to ${prefixList}`,
        };
      }),
    };

    return new MdaaSecurityGroup(this, `neptune-sg-${clusterName}`, {
      vpc,
      naming: this.props.naming,
      securityGroupName: `neptune-${clusterName}`,
      description: `Security group for Neptune cluster ${clusterName} - port ${NEPTUNE_PORT}`,
      ingressRules,
      egressRules,
    });
  }

  /**
   * Creates the Neptune DB cluster with IAM auth, KMS encryption, subnet group,
   * security group, cluster parameter group, audit log export, associated (externally
   * managed) IAM roles, backup retention, maintenance window, deletion protection,
   * and optional serverless config.
   */
  private createCluster(
    clusterName: string,
    clusterIdentifier: string,
    clusterConfig: ClusterConfig,
    kmsKey: kms.IKey,
    subnetGroup: neptune.CfnDBSubnetGroup,
    securityGroup: ec2.ISecurityGroup,
    clusterParameterGroup: neptune.CfnDBClusterParameterGroup,
  ): neptune.CfnDBCluster {
    // Resolve externally-managed bulk-loader/export role refs into associated role ARNs.
    const associatedRoleArns: string[] = [
      ...this.props.roleHelper
        .resolveRoleRefsWithOrdinals(clusterConfig.bulkLoaderRoleRefs ?? [], `${clusterName}BulkLoader`)
        .map(role => role.arn()),
      ...this.props.roleHelper
        .resolveRoleRefsWithOrdinals(clusterConfig.exportRoleRefs ?? [], `${clusterName}Export`)
        .map(role => role.arn()),
    ];
    const associatedRoles: neptune.CfnDBCluster.DBClusterRoleProperty[] = associatedRoleArns.map(roleArn => ({
      roleArn,
    }));

    let serverlessScalingConfiguration: neptune.CfnDBCluster.ServerlessScalingConfigurationProperty | undefined;
    if (clusterConfig.serverless) {
      serverlessScalingConfiguration = {
        minCapacity: clusterConfig.serverless.minCapacity,
        maxCapacity: clusterConfig.serverless.maxCapacity,
      };
    }

    const cluster = new neptune.CfnDBCluster(this, `NeptuneCluster-${clusterName}`, {
      dbClusterIdentifier: clusterIdentifier,
      engineVersion: clusterConfig.engineVersion,
      iamAuthEnabled: true,
      storageEncrypted: true,
      kmsKeyId: kmsKey.keyArn,
      dbSubnetGroupName: subnetGroup.dbSubnetGroupName,
      vpcSecurityGroupIds: [securityGroup.securityGroupId],
      dbClusterParameterGroupName: clusterParameterGroup.name,
      enableCloudwatchLogsExports: ['audit'],
      associatedRoles: associatedRoles.length > 0 ? associatedRoles : undefined,
      backupRetentionPeriod: clusterConfig.backupRetentionDays ?? 7,
      preferredMaintenanceWindow: clusterConfig.preferredMaintenanceWindow,
      deletionProtection: clusterConfig.deletionProtection ?? true,
      serverlessScalingConfiguration,
    });

    // Take a final snapshot if the cluster is ever deleted by CloudFormation, rather
    // than relying on the resource type's default deletion policy.
    cluster.applyRemovalPolicy(RemovalPolicy.SNAPSHOT);

    // Ensure cluster depends on subnet group and parameter group
    cluster.addResourceDependency(subnetGroup);
    cluster.addResourceDependency(clusterParameterGroup);

    return cluster;
  }

  /**
   * Creates the Neptune DB instances declared in the cluster's instances map.
   * Each instance uses its configured instance class and (optional) availability
   * zone and is associated with the cluster's instance parameter group.
   */
  private createInstances(
    clusterName: string,
    clusterConfig: ClusterConfig,
    cluster: neptune.CfnDBCluster,
    instanceParameterGroup: neptune.CfnDBParameterGroup,
  ): neptune.CfnDBInstance[] {
    const instances: neptune.CfnDBInstance[] = [];

    for (const [instanceName, instanceConfig] of Object.entries(clusterConfig.instances)) {
      const instance = new neptune.CfnDBInstance(this, `NeptuneInstance-${clusterName}-${instanceName}`, {
        dbInstanceIdentifier: this.neptuneResourceName(`${clusterName}-${instanceName}`),
        dbInstanceClass: instanceConfig.instanceClass,
        dbClusterIdentifier: cluster.dbClusterIdentifier,
        dbParameterGroupName: instanceParameterGroup.name,
        availabilityZone: instanceConfig.availabilityZone,
        autoMinorVersionUpgrade: clusterConfig.autoMinorVersionUpgrade ?? true,
      });

      instance.addResourceDependency(cluster);
      // The parameter group is referenced by its literal name, which carries no implicit
      // CloudFormation dependency. Without this, stack deletion removes the group while
      // the instance is still a member, and fails.
      instance.addResourceDependency(instanceParameterGroup);

      instances.push(instance);
    }

    return instances;
  }

  /**
   * Creates CloudWatch alarms (via the compliant MdaaAlarm wrapper) for Neptune
   * metrics when alarm configuration is defined. Only creates alarms for metrics
   * with defined thresholds. CPUUtilization defaults to 80 if not specified.
   * Optionally sends alarm notifications to an SNS topic.
   */
  private createAlarms(clusterName: string, clusterConfig: ClusterConfig, cluster: neptune.CfnDBCluster): void {
    const alarmConfig = clusterConfig.alarms;
    if (!alarmConfig) {
      return;
    }

    const clusterIdentifier = cluster.dbClusterIdentifier!;
    const alarmActions = alarmConfig.snsTopicArn ? [alarmConfig.snsTopicArn] : undefined;

    const alarmDefs: {
      metricName: string;
      threshold: number | undefined;
      comparisonOperator: string;
      alarmSuffix: string;
    }[] = [
      {
        metricName: 'CPUUtilization',
        threshold: alarmConfig.cpuUtilizationThreshold ?? 80,
        comparisonOperator: 'GreaterThanThreshold',
        alarmSuffix: 'cpu-utilization',
      },
      {
        metricName: 'FreeableMemory',
        threshold: alarmConfig.freeableMemoryThreshold,
        comparisonOperator: 'LessThanThreshold',
        alarmSuffix: 'freeable-memory',
      },
      {
        metricName: 'VolumeBytesUsed',
        threshold: alarmConfig.volumeBytesUsedThreshold,
        comparisonOperator: 'GreaterThanThreshold',
        alarmSuffix: 'volume-bytes-used',
      },
    ];

    for (const def of alarmDefs) {
      if (def.threshold === undefined) {
        continue;
      }

      new MdaaAlarm(this, `Alarm-${clusterName}-${def.alarmSuffix}`, {
        naming: this.props.naming,
        alarmName: this.baseprops.naming
          .withResourceType(MdaaResourceType.RDS_CLUSTER)
          .resourceName(`${clusterName}-alarm-${def.alarmSuffix}`),
        namespace: 'AWS/Neptune',
        metricName: def.metricName,
        statistic: 'Average',
        period: 300,
        dimensions: {
          DBClusterIdentifier: clusterIdentifier,
        },
        threshold: def.threshold,
        evaluationPeriods: 3,
        comparisonOperator: def.comparisonOperator,
        treatMissingData: 'missing',
        alarmActions,
      });
    }
  }

  /**
   * Publishes SSM parameters (and matching CloudFormation outputs/exports) for the
   * cluster endpoint, reader endpoint, port, cluster ARN and IAM auth resource ARN via
   * the MDAA MdaaParamAndOutput helper, namespaced by cluster name. The KMS key ARN is
   * already published by the MdaaKmsKey construct.
   *
   * The cluster ARN is the RDS-namespace ARN Neptune management APIs use. The IAM auth
   * resource ARN is the `neptune-db` ARN that IAM policies granting `neptune-db:*`
   * data-plane actions must name; append `/*` to cover every database in the cluster.
   * Consumers grant themselves read access to these parameters through their own IAM
   * policies, since SSM parameters carry no resource policy.
   */
  private publishSsmParameters(clusterName: string, clusterIdentifier: string, cluster: neptune.CfnDBCluster): void {
    const params: { name: string; value: string }[] = [
      { name: 'cluster-endpoint', value: cluster.attrEndpoint },
      { name: 'reader-endpoint', value: cluster.attrReadEndpoint },
      { name: 'port', value: cluster.attrPort },
      {
        name: 'cluster-arn',
        value: `arn:${Aws.PARTITION}:rds:${Aws.REGION}:${Aws.ACCOUNT_ID}:cluster:${clusterIdentifier}`,
      },
      {
        name: 'iam-auth-resource-arn',
        value: `arn:${Aws.PARTITION}:neptune-db:${Aws.REGION}:${Aws.ACCOUNT_ID}:${cluster.attrClusterResourceId}`,
      },
    ];

    params.forEach(
      p =>
        new MdaaParamAndOutput(
          this,
          {
            naming: this.props.naming,
            resourceType: 'neptune',
            resourceId: clusterName,
            name: p.name,
            value: p.value,
          },
          this.scope,
        ),
    );
  }
}
