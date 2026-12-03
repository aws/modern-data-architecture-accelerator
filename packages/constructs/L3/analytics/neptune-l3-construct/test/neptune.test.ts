/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { Template } from 'aws-cdk-lib/assertions';
import * as fc from 'fast-check';
import { ClusterConfig, InstanceConfig, NeptuneL3Construct, NeptuneL3ConstructProps } from '../lib';

/**
 * Feature: mdaa-neptune-module
 *
 * Functional / property tests for the Neptune L3 construct (clusters:/instances: API).
 */

/**
 * A bag of CloudFormation resource properties keyed by string. Values are
 * `unknown`; the tests narrow them with explicit helpers (asRecord/asRecordArray)
 * at the point of access. This keeps the tests free of `any`.
 */
type CfnProps = Record<string, unknown>;

/** A CloudFormation resource as it appears in a synthesized template's `Resources` map. */
interface CfnResource {
  Type: string;
  Properties: CfnProps;
}

// --- Arbitraries ---

const engineVersionArb = fc.constantFrom('1.3.2.1', '1.3.3.0', '1.4.0.0', '1.4.1.0');
const instanceClassArb = fc.constantFrom('db.r6g.large', 'db.r6g.xlarge', 'db.r6g.2xlarge', 'db.t4g.medium');
const instanceCountArb = fc.integer({ min: 1, max: 3 });
const paramKeyArb = fc.constantFrom('neptune_lab_mode', 'neptune_streams', 'neptune_lookup_cache');
const paramValueArb = fc.constantFrom('0', '1', 'ReadWriteConflictDetection');
const clusterParamsArb = fc.option(fc.dictionary(paramKeyArb, paramValueArb, { minKeys: 1, maxKeys: 2 }), {
  nil: undefined,
});
const instanceParamsArb = fc.option(fc.dictionary(paramKeyArb, paramValueArb, { minKeys: 1, maxKeys: 2 }), {
  nil: undefined,
});
const queryTimeoutArb = fc.option(fc.integer({ min: 10000, max: 300000 }), { nil: undefined });
const subnetIdsArb = fc.array(
  fc.integer({ min: 1000, max: 9999 }).map(n => `subnet-${n.toString(16).padStart(4, '0')}`),
  { minLength: 2, maxLength: 4 },
);
const cidrBlocksArb = fc.array(
  fc.oneof(
    fc.integer({ min: 0, max: 255 }).map(x => `10.${x}.0.0/16`),
    fc.integer({ min: 16, max: 31 }).map(x => `172.${x}.0.0/16`),
    fc.integer({ min: 0, max: 255 }).map(x => `192.168.${x}.0/24`),
  ),
  { minLength: 1, maxLength: 3 },
);
const sgIdsArb = fc.array(
  fc.integer({ min: 0, max: 99999999 }).map(n => `sg-${n.toString(16).padStart(8, '0')}`),
  { minLength: 0, maxLength: 2 },
);

// --- Helpers ---

const DEFAULT_SUBNETS = ['subnet-0abc123def456', 'subnet-0def789abc012'];
const DEFAULT_VPC = 'vpc-0abc123def456';

/** Narrow an `unknown` template value to a keyed record for nested property access. */
function asRecord(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>;
}

/** Narrow an `unknown` template value to an array of records. */
function asRecordArray(value: unknown): Record<string, unknown>[] {
  return (value as Record<string, unknown>[]) ?? [];
}

/**
 * Build N instances (writer, reader-1, reader-2, ...) with a shared instance config.
 */
function buildInstances(
  count: number,
  instanceConfig: Partial<InstanceConfig> = {},
): {
  [name: string]: InstanceConfig;
} {
  const instances: { [name: string]: InstanceConfig } = {};
  for (let i = 0; i < count; i++) {
    const name = i === 0 ? 'writer' : `reader-${i}`;
    instances[name] = { instanceClass: 'db.r6g.large', ...instanceConfig };
  }
  return instances;
}

/**
 * Synthesize a stack with a single cluster 'primary'. clusterOverrides/instanceOverrides
 * tune the cluster and its (single, unless count given) instance. propsOverrides tune
 * the top-level construct props.
 */
function synthesizeTemplate(
  options: {
    clusterOverrides?: Partial<ClusterConfig>;
    instanceOverrides?: Partial<InstanceConfig>;
    instanceCount?: number;
    propsOverrides?: Partial<NeptuneL3ConstructProps>;
  } = {},
): Record<string, unknown> {
  const { clusterOverrides = {}, instanceOverrides = {}, instanceCount = 1, propsOverrides = {} } = options;
  const testApp = new MdaaTestApp();
  const roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);

  const cluster: ClusterConfig = {
    engineVersion: '1.3.2.1',
    vpcId: DEFAULT_VPC,
    subnetIds: DEFAULT_SUBNETS,
    instances: buildInstances(instanceCount, instanceOverrides),
    ...clusterOverrides,
  };

  const defaultProps: NeptuneL3ConstructProps = {
    naming: testApp.naming,
    roleHelper,
    clusters: { primary: cluster },
    ...propsOverrides,
  };

  new NeptuneL3Construct(testApp.testStack, 'Neptune', defaultProps);
  return Template.fromStack(testApp.testStack).toJSON();
}

function extractResources(
  templateJson: Record<string, unknown>,
  resourceType: string,
): Array<{ logicalId: string; resource: CfnResource }> {
  const resources = (templateJson.Resources as Record<string, CfnResource>) || {};
  return Object.entries(resources)
    .filter(([, r]) => r.Type === resourceType)
    .map(([logicalId, r]) => ({ logicalId, resource: r }));
}

function deepContainsString(value: unknown, search: string): boolean {
  if (typeof value === 'string') return value.includes(search);
  if (Array.isArray(value)) return value.some(v => deepContainsString(v, search));
  if (value && typeof value === 'object') return Object.values(value).some(v => deepContainsString(v, search));
  return false;
}

// --- Property Tests ---

describe('Feature: mdaa-neptune-module', () => {
  /**
   * Property 8: Parameter groups have audit logging and custom parameters
   * **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6**
   */
  describe('Property 8: Parameter groups have audit logging and custom parameters', () => {
    it('cluster/instance parameter groups shall have audit logging and custom parameters applied', () => {
      fc.assert(
        fc.property(
          engineVersionArb,
          clusterParamsArb,
          queryTimeoutArb,
          instanceParamsArb,
          (engineVersion, clusterParameters, queryTimeoutMs, instanceParameters) => {
            const tmpl = synthesizeTemplate({
              clusterOverrides: { engineVersion, clusterParameters, queryTimeoutMs, instanceParameters },
            });

            const clusterParamGroups = extractResources(tmpl, 'AWS::Neptune::DBClusterParameterGroup');
            expect(clusterParamGroups.length).toBe(1);
            const cpgParams = asRecord(clusterParamGroups[0].resource.Properties.Parameters);

            expect(cpgParams.neptune_enable_audit_log).toBe('1');
            Object.entries(clusterParameters ?? {}).forEach(([key, value]) => {
              expect(cpgParams[key]).toBe(value);
            });
            expect(queryTimeoutMs === undefined || cpgParams.neptune_query_timeout === String(queryTimeoutMs)).toBe(
              true,
            );

            const [maj, min] = engineVersion.split('.');
            expect(clusterParamGroups[0].resource.Properties.Family).toBe(`neptune${maj}.${min}`);

            const instanceParamGroups = extractResources(tmpl, 'AWS::Neptune::DBParameterGroup');
            expect(instanceParamGroups.length).toBe(1);
            expect(instanceParamGroups[0].resource.Properties.Family).toBe(`neptune${maj}.${min}`);
            const ipgParams = asRecord(instanceParamGroups[0].resource.Properties.Parameters);
            Object.entries(instanceParameters ?? {}).forEach(([key, value]) => {
              expect(ipgParams[key]).toBe(value);
            });
            return true;
          },
        ),
        { numRuns: 10 },
      );
    });
  });

  /**
   * Property 9: KMS key with rotation and a scoped CloudWatch Logs grant
   * **Validates: Requirements 6.1, 6.2**
   */
  describe('Property 9: KMS key with rotation and scoped CloudWatch Logs grant', () => {
    function keyStatements(tmpl: Record<string, unknown>): Record<string, unknown>[][] {
      const kmsKeys = extractResources(tmpl, 'AWS::KMS::Key');
      expect(kmsKeys.length).toBeGreaterThan(0);
      return kmsKeys.map(({ resource }) => {
        expect(resource.Properties.EnableKeyRotation).toBe(true);
        return asRecordArray(asRecord(resource.Properties.KeyPolicy).Statement);
      });
    }

    it("KMS key shall grant the CloudWatch Logs service principal, scoped to this account's log groups", () => {
      fc.assert(
        fc.property(engineVersionArb, instanceClassArb, instanceCountArb, (engineVersion, instanceClass, count) => {
          const tmpl = synthesizeTemplate({
            clusterOverrides: { engineVersion },
            instanceOverrides: { instanceClass },
            instanceCount: count,
          });
          keyStatements(tmpl).forEach(statements => {
            const logsStatement = statements.find(stmt => stmt.Sid === 'AllowCloudWatchLogsServicePrincipal');
            expect(logsStatement).toBeDefined();
            expect(logsStatement?.Effect).toBe('Allow');
            // Regional logs service principal, built from intrinsics so it is partition-agnostic.
            const service = asRecord(logsStatement?.Principal).Service;
            expect(deepContainsString(service, 'logs.')).toBe(true);
            expect(typeof service === 'string' && /amazonaws\.com/.test(service)).toBe(false);
            const actions = logsStatement?.Action;
            const actionList = Array.isArray(actions) ? actions : [actions];
            expect(actionList).toEqual(
              expect.arrayContaining(['kms:Encrypt*', 'kms:Decrypt*', 'kms:GenerateDataKey*']),
            );
            // Use is limited to this cluster's audit log group via the encryption context.
            const arnEquals = asRecord(asRecord(logsStatement?.Condition).ArnEquals);
            const context = arnEquals['kms:EncryptionContext:aws:logs:arn'];
            expect(context).toBeDefined();
            expect(deepContainsString(context, ':logs:')).toBe(true);
            expect(deepContainsString(context, 'AWS::AccountId')).toBe(true);
            const logGroupName = String(
              extractResources(tmpl, 'AWS::Logs::LogGroup')[0].resource.Properties.LogGroupName,
            );
            expect(deepContainsString(context, `:log-group:${logGroupName}`)).toBe(true);
          });
          return true;
        }),
        { numRuns: 10 },
      );
    });

    it('KMS key shall not carry a Neptune service-principal statement', () => {
      // Neptune encrypts storage through grants created for the calling principal, which the
      // account-root statement delegates to IAM. A service-principal statement conditioned on
      // kms:ViaService can never match, so the construct does not emit one.
      keyStatements(synthesizeTemplate()).forEach(statements => {
        expect(statements.find(stmt => stmt.Sid === 'AllowNeptuneServicePrincipal')).toBeUndefined();
        expect(statements.some(stmt => deepContainsString(stmt.Principal, 'rds.'))).toBe(false);
      });
    });
  });

  /**
   * Property 10: Audit log group has KMS encryption and 90-day retention
   * **Validates: Requirements 6.3, 9.2, 9.3**
   */
  describe('Property 10: Log group has KMS encryption and 90-day retention', () => {
    it('log group shall have KMS encryption and 90-day retention', () => {
      const tmpl = synthesizeTemplate();
      const logGroups = extractResources(tmpl, 'AWS::Logs::LogGroup');
      expect(logGroups.length).toBeGreaterThan(0);
      logGroups.forEach(({ resource }) => {
        expect(resource.Properties.KmsKeyId).toBeDefined();
        expect(resource.Properties.RetentionInDays).toBe(90);
      });
    });

    // Neptune exports audit logs to a fixed service-defined group name and only
    // reuses a pre-existing group when the name matches exactly. If the name
    // drifts, Neptune silently creates its own unencrypted, never-expire group
    // and the CMK encryption/retention above would not apply to the real logs.
    it('audit log group name shall match the name Neptune exports to', () => {
      const tmpl = synthesizeTemplate();
      const logGroups = extractResources(tmpl, 'AWS::Logs::LogGroup');
      const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
      expect(logGroups.length).toBeGreaterThan(0);
      expect(clusters.length).toBeGreaterThan(0);

      const clusterIdentifiers = clusters.map(({ resource }) => resource.Properties.DBClusterIdentifier as string);
      logGroups.forEach(({ resource }) => {
        const logGroupName = resource.Properties.LogGroupName as string;
        expect(logGroupName).toMatch(/^\/aws\/neptune\/.+\/audit$/);
        // The middle segment must be one of the deployed cluster identifiers.
        const identifier = logGroupName.replace(/^\/aws\/neptune\//, '').replace(/\/audit$/, '');
        expect(clusterIdentifiers).toContain(identifier);
      });
    });
  });

  /**
   * Property 7: Subnet group contains configured subnet IDs
   * **Validates: Requirements 4.1, 4.2, 4.3**
   */
  describe('Property 7: Subnet group contains configured subnet IDs', () => {
    it('subnet group shall contain the configured subnet IDs with MDAA naming and org/domain/env description', () => {
      fc.assert(
        fc.property(subnetIdsArb, subnetIds => {
          const tmpl = synthesizeTemplate({ clusterOverrides: { subnetIds } });
          const subnetGroups = extractResources(tmpl, 'AWS::Neptune::DBSubnetGroup');
          expect(subnetGroups.length).toBe(1);
          const sgProps = subnetGroups[0].resource.Properties;
          expect(sgProps.SubnetIds).toEqual(subnetIds);
          const groupName = String(sgProps.DBSubnetGroupName);
          expect(groupName).toContain('test-org');
          expect(groupName).toContain('test-domain');
          expect(groupName).toContain('test-env');
          expect(String(sgProps.DBSubnetGroupDescription)).toContain('test-org');
          return true;
        }),
        { numRuns: 10 },
      );
    });
  });

  /**
   * Property 14: Security group ingress rules match config on port 8182
   * **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**
   */
  describe('Property 14: Security group ingress rules match config on port 8182', () => {
    it('security group shall have ingress rules for each configured source on port 8182 and no 0.0.0.0/0', () => {
      fc.assert(
        fc.property(cidrBlocksArb, sgIdsArb, (ingressCidrBlocks, ingressSecurityGroupIds) => {
          const tmpl = synthesizeTemplate({
            clusterOverrides: { securityGroup: { ingressCidrBlocks, ingressSecurityGroupIds } },
          });
          // MdaaSecurityGroup emits separate AWS::EC2::SecurityGroupIngress resources
          // rather than inline SecurityGroupIngress on the security group.
          const ingressRules = extractResources(tmpl, 'AWS::EC2::SecurityGroupIngress').map(r => r.resource.Properties);
          // Arbitraries may generate duplicates that collapse; assert one rule per distinct source.
          const distinctSources = new Set([...ingressCidrBlocks, ...ingressSecurityGroupIds]);
          expect(ingressRules.length).toBe(distinctSources.size);
          ingressCidrBlocks.forEach(cidr => {
            const matchingRule = ingressRules.find(
              rule =>
                rule.CidrIp === cidr && rule.FromPort === 8182 && rule.ToPort === 8182 && rule.IpProtocol === 'tcp',
            );
            expect(matchingRule).toBeDefined();
          });
          ingressSecurityGroupIds.forEach(sgId => {
            const matchingRule = ingressRules.find(
              rule =>
                rule.SourceSecurityGroupId === sgId &&
                rule.FromPort === 8182 &&
                rule.ToPort === 8182 &&
                rule.IpProtocol === 'tcp',
            );
            expect(matchingRule).toBeDefined();
          });
          ingressRules.forEach(rule => {
            expect(rule.CidrIp).not.toBe('0.0.0.0/0');
          });
          return true;
        }),
        { numRuns: 10 },
      );
    });
  });

  /**
   * Property 3: Cluster security configuration invariants
   * **Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6, 6.4, 9.1**
   */
  describe('Property 3: Cluster security configuration invariants', () => {
    it('cluster shall have IAM auth, encryption, subnet group, security group, parameter group, and audit log export', () => {
      fc.assert(
        fc.property(
          engineVersionArb,
          instanceClassArb,
          instanceCountArb,
          subnetIdsArb,
          (engineVersion, instanceClass, count, subnetIds) => {
            const tmpl = synthesizeTemplate({
              clusterOverrides: { engineVersion, subnetIds },
              instanceOverrides: { instanceClass },
              instanceCount: count,
            });
            const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
            expect(clusters.length).toBe(1);
            const clusterProps = clusters[0].resource.Properties;
            expect(clusterProps.IamAuthEnabled).toBe(true);
            expect(clusterProps.StorageEncrypted).toBe(true);
            expect(clusterProps.KmsKeyId).toBeDefined();
            expect(clusterProps.DBSubnetGroupName).toBeDefined();
            expect(Array.isArray(clusterProps.VpcSecurityGroupIds)).toBe(true);
            expect((clusterProps.VpcSecurityGroupIds as unknown[]).length).toBeGreaterThan(0);
            expect(clusterProps.DBClusterParameterGroupName).toBeDefined();
            expect(clusterProps.EnableCloudwatchLogsExports).toContain('audit');
            return true;
          },
        ),
        { numRuns: 10 },
      );
    });
  });

  /**
   * Property 4: Cluster engine version and naming match config
   * **Validates: Requirements 2.1, 2.7**
   */
  describe('Property 4: Cluster engine version and naming match config', () => {
    it('cluster engine version shall match config and identifier shall follow MDAA naming', () => {
      fc.assert(
        fc.property(engineVersionArb, instanceClassArb, (engineVersion, instanceClass) => {
          const tmpl = synthesizeTemplate({
            clusterOverrides: { engineVersion },
            instanceOverrides: { instanceClass },
          });
          const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
          expect(clusters.length).toBe(1);
          const clusterProps = clusters[0].resource.Properties;
          expect(clusterProps.EngineVersion).toBe(engineVersion);
          const clusterId = String(clusterProps.DBClusterIdentifier);
          expect(clusterId).toContain('test-org');
          expect(clusterId).toContain('test-domain');
          expect(clusterId).toContain('test-env');
          // Sanitized: no consecutive hyphens, <= 63 chars.
          expect(clusterId).not.toMatch(/--/);
          expect(clusterId.length).toBeLessThanOrEqual(63);
          return true;
        }),
        { numRuns: 10 },
      );
    });
  });

  /**
   * Property 5: Serverless scaling configuration applied when set
   * **Validates: Requirements 2.8**
   */
  describe('Property 5: Serverless scaling configuration', () => {
    const serverlessMinArb = fc.integer({ min: 1, max: 128 });
    const serverlessMaxArb = fc.integer({ min: 1, max: 128 });

    it('serverless config shall be applied when provided', () => {
      fc.assert(
        fc.property(engineVersionArb, serverlessMinArb, serverlessMaxArb, (engineVersion, a, b) => {
          // Only valid Serverless configs: ordered capacity bounds and db.serverless instances.
          const minCapacity = Math.min(a, b);
          const maxCapacity = Math.max(a, b);
          const tmpl = synthesizeTemplate({
            clusterOverrides: { engineVersion, serverless: { minCapacity, maxCapacity } },
            instanceOverrides: { instanceClass: 'db.serverless' },
          });
          const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
          expect(clusters.length).toBe(1);
          const scaling = asRecord(clusters[0].resource.Properties.ServerlessScalingConfiguration);
          expect(scaling.MinCapacity).toBe(minCapacity);
          expect(scaling.MaxCapacity).toBe(maxCapacity);
          return true;
        }),
        { numRuns: 10 },
      );
    });

    it('serverless config shall be absent when not provided', () => {
      const tmpl = synthesizeTemplate();
      const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
      expect(clusters[0].resource.Properties.ServerlessScalingConfiguration).toBeUndefined();
    });
  });

  /**
   * Property 6: Instance count, class, AZ, and parameter group match config
   * **Validates: Requirements 3.1, 3.2, 3.4, 3.5**
   */
  describe('Property 6: Instance count, class, and parameter group match config', () => {
    it('template shall contain one instance per named instance with the specified class and parameter group', () => {
      fc.assert(
        fc.property(engineVersionArb, instanceClassArb, instanceCountArb, (engineVersion, instanceClass, count) => {
          const tmpl = synthesizeTemplate({
            clusterOverrides: { engineVersion },
            instanceOverrides: { instanceClass },
            instanceCount: count,
          });
          const instances = extractResources(tmpl, 'AWS::Neptune::DBInstance');
          expect(instances.length).toBe(count);
          instances.forEach(({ resource }) => {
            expect(resource.Properties.DBInstanceClass).toBe(instanceClass);
            expect(resource.Properties.DBParameterGroupName).toBeDefined();
          });
          return true;
        }),
        { numRuns: 10 },
      );
    });

    it('instance shall set AvailabilityZone when configured and omit it otherwise', () => {
      const withAz = synthesizeTemplate({ instanceOverrides: { availabilityZone: 'test-regiona' } });
      expect(extractResources(withAz, 'AWS::Neptune::DBInstance')[0].resource.Properties.AvailabilityZone).toBe(
        'test-regiona',
      );

      const noAz = synthesizeTemplate();
      expect(
        extractResources(noAz, 'AWS::Neptune::DBInstance')[0].resource.Properties.AvailabilityZone,
      ).toBeUndefined();
    });
  });

  /**
   * Property 13: Externally-managed roles associated with cluster
   * **Validates: Requirements 7.5**
   */
  describe('Property 13: Associated roles from role refs', () => {
    it('cluster shall have associated roles when bulkLoaderRoleRefs are defined', () => {
      const tmpl = synthesizeTemplate({
        clusterOverrides: { bulkLoaderRoleRefs: [{ arn: 'arn:test-partition:iam::test-account:role/loader' }] },
      });
      const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
      const associated = asRecordArray(clusters[0].resource.Properties.AssociatedRoles);
      expect(associated.length).toBeGreaterThanOrEqual(1);
      expect(associated[0].RoleArn).toBe('arn:test-partition:iam::test-account:role/loader');
    });

    it('cluster shall have two associated roles when both bulk loader and export refs are defined', () => {
      const tmpl = synthesizeTemplate({
        clusterOverrides: {
          bulkLoaderRoleRefs: [{ arn: 'arn:test-partition:iam::test-account:role/loader' }],
          exportRoleRefs: [{ arn: 'arn:test-partition:iam::test-account:role/export' }],
        },
      });
      const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
      expect(asRecordArray(clusters[0].resource.Properties.AssociatedRoles).length).toBe(2);
    });

    it('cluster shall have no associated roles when no role refs are defined', () => {
      const tmpl = synthesizeTemplate();
      const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
      expect(clusters[0].resource.Properties.AssociatedRoles).toBeUndefined();
    });
  });

  /**
   * Property 16: Cluster operational defaults
   * **Validates: Requirements 10.1, 10.2, 10.3, 10.4**
   */
  describe('Property 16: Cluster operational defaults', () => {
    it('backup retention shall match config or default to 7', () => {
      fc.assert(
        fc.property(fc.option(fc.integer({ min: 1, max: 35 }), { nil: undefined }), backupRetentionDays => {
          const tmpl = synthesizeTemplate({ clusterOverrides: { backupRetentionDays } });
          const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
          expect(clusters[0].resource.Properties.BackupRetentionPeriod).toBe(backupRetentionDays ?? 7);
          return true;
        }),
        { numRuns: 10 },
      );
    });

    it('preferred maintenance window shall match config when provided', () => {
      const withWindow = synthesizeTemplate({
        clusterOverrides: { preferredMaintenanceWindow: 'sun:06:00-sun:07:00' },
      });
      expect(
        extractResources(withWindow, 'AWS::Neptune::DBCluster')[0].resource.Properties.PreferredMaintenanceWindow,
      ).toBe('sun:06:00-sun:07:00');
      const noWindow = synthesizeTemplate();
      expect(
        extractResources(noWindow, 'AWS::Neptune::DBCluster')[0].resource.Properties.PreferredMaintenanceWindow,
      ).toBeUndefined();
    });

    it('deletion protection shall default to true or match explicit config', () => {
      fc.assert(
        fc.property(fc.option(fc.boolean(), { nil: undefined }), deletionProtection => {
          const tmpl = synthesizeTemplate({ clusterOverrides: { deletionProtection } });
          const clusters = extractResources(tmpl, 'AWS::Neptune::DBCluster');
          expect(clusters[0].resource.Properties.DeletionProtection).toBe(deletionProtection ?? true);
          return true;
        }),
        { numRuns: 10 },
      );
    });
  });

  /**
   * Property 15: CloudWatch alarms match config with SNS topic
   * **Validates: Requirements 9.4, 9.5**
   */
  describe('Property 15: CloudWatch alarms match config with SNS topic', () => {
    it('alarms shall be created for each metric with a defined threshold', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 50, max: 100 }),
          fc.option(fc.integer({ min: 100000000, max: 10000000000 }), { nil: undefined }),
          fc.option(fc.integer({ min: 1000000000, max: 1000000000000 }), { nil: undefined }),
          fc.option(fc.constantFrom('arn:test-partition:sns:test-region:test-account:my-topic'), { nil: undefined }),
          (cpu, mem, vol, snsTopicArn) => {
            const tmpl = synthesizeTemplate({
              clusterOverrides: {
                alarms: {
                  cpuUtilizationThreshold: cpu,
                  freeableMemoryThreshold: mem,
                  volumeBytesUsedThreshold: vol,
                  snsTopicArn,
                },
              },
            });
            const alarms = extractResources(tmpl, 'AWS::CloudWatch::Alarm');
            let expectedCount = 1; // CPU always present
            if (mem !== undefined) expectedCount++;
            if (vol !== undefined) expectedCount++;
            expect(alarms.length).toBe(expectedCount);
            alarms.forEach(({ resource }) => {
              expect(resource.Properties.Namespace).toBe('AWS/Neptune');
              const actionsContainTopic =
                snsTopicArn === undefined || JSON.stringify(resource.Properties.AlarmActions).includes(snsTopicArn);
              expect(actionsContainTopic).toBe(true);
            });
            const cpuAlarm = alarms.find(a => a.resource.Properties.MetricName === 'CPUUtilization');
            expect(cpuAlarm?.resource.Properties.Threshold).toBe(cpu);
            return true;
          },
        ),
        { numRuns: 10 },
      );
    });

    it('no alarms shall be created when alarms is omitted', () => {
      const tmpl = synthesizeTemplate();
      expect(extractResources(tmpl, 'AWS::CloudWatch::Alarm').length).toBe(0);
    });
  });

  /**
   * Property 17: SSM parameters published per cluster with MDAA naming
   * **Validates: Requirements 11.1, 11.2, 11.3**
   */
  describe('Property 17: SSM parameters published with MDAA naming', () => {
    it('SSM parameters shall exist for endpoint, reader-endpoint, port, cluster-arn, and iam-auth-resource-arn', () => {
      const tmpl = synthesizeTemplate();
      const ssmParams = extractResources(tmpl, 'AWS::SSM::Parameter');
      const neptuneNames = ssmParams
        .map(p => p.resource.Properties.Name)
        .filter((n): n is string => typeof n === 'string' && n.includes('/neptune/'));
      ['cluster-endpoint', 'reader-endpoint', 'port', 'cluster-arn', 'iam-auth-resource-arn'].forEach(suffix => {
        expect(neptuneNames.some(n => n.endsWith(suffix))).toBe(true);
      });
    });

    it('cluster-arn shall be the RDS cluster ARN and iam-auth-resource-arn the neptune-db resource ARN', () => {
      const tmpl = synthesizeTemplate();
      const ssmParams = extractResources(tmpl, 'AWS::SSM::Parameter');
      const valueOf = (suffix: string): string =>
        JSON.stringify(
          ssmParams.find(p => String(p.resource.Properties.Name).endsWith(`/neptune/primary/${suffix}`))?.resource
            .Properties.Value,
        );
      const clusterIdentifier = String(
        extractResources(tmpl, 'AWS::Neptune::DBCluster')[0].resource.Properties.DBClusterIdentifier,
      );
      expect(valueOf('cluster-arn')).toContain(':rds:');
      expect(valueOf('cluster-arn')).toContain(`:cluster:${clusterIdentifier}`);
      expect(valueOf('iam-auth-resource-arn')).toContain(':neptune-db:');
      expect(valueOf('iam-auth-resource-arn')).toContain('ClusterResourceId');
    });
  });

  /**
   * Property 2: Placeholder resolution completeness
   * **Validates: Requirements 1.2**
   */
  describe('Property 2: Placeholder resolution completeness', () => {
    it('synthesized template shall contain no unresolved {{placeholder}} tokens', () => {
      const tmpl = synthesizeTemplate({
        clusterOverrides: {
          alarms: { cpuUtilizationThreshold: 80, snsTopicArn: 'arn:test-partition:sns:test-region:test-account:t' },
        },
      });
      expect(JSON.stringify(tmpl)).not.toMatch(/\{\{[^}]+\}\}/);
    });
  });

  /**
   * Multi-cluster: each named cluster produces its own independent resources.
   */
  describe('Multiple named clusters', () => {
    it('shall create independent clusters, subnet groups, and KMS keys per named cluster', () => {
      const testApp = new MdaaTestApp();
      const roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);
      new NeptuneL3Construct(testApp.testStack, 'Neptune', {
        naming: testApp.naming,
        roleHelper,
        clusters: {
          graph: {
            engineVersion: '1.3.2.1',
            vpcId: DEFAULT_VPC,
            subnetIds: DEFAULT_SUBNETS,
            instances: { writer: { instanceClass: 'db.r6g.large' } },
          },
          analytics: {
            engineVersion: '1.3.2.1',
            vpcId: 'vpc-0fedcba9876543210',
            subnetIds: ['subnet-0aaa111bbb222', 'subnet-0ccc333ddd444'],
            serverless: { minCapacity: 2.5, maxCapacity: 128 },
            instances: { serverless: { instanceClass: 'db.serverless' } },
          },
        },
      });
      const tmpl = Template.fromStack(testApp.testStack).toJSON();
      expect(extractResources(tmpl, 'AWS::Neptune::DBCluster').length).toBe(2);
      // Each cluster is placed in its own network.
      const subnetSets = extractResources(tmpl, 'AWS::Neptune::DBSubnetGroup').map(
        g => g.resource.Properties.SubnetIds,
      );
      expect(subnetSets).toEqual(
        expect.arrayContaining([DEFAULT_SUBNETS, ['subnet-0aaa111bbb222', 'subnet-0ccc333ddd444']]),
      );
      const sgVpcs = extractResources(tmpl, 'AWS::EC2::SecurityGroup').map(g => g.resource.Properties.VpcId);
      expect(sgVpcs).toEqual(expect.arrayContaining([DEFAULT_VPC, 'vpc-0fedcba9876543210']));
      expect(extractResources(tmpl, 'AWS::Neptune::DBSubnetGroup').length).toBe(2);
      expect(extractResources(tmpl, 'AWS::KMS::Key').length).toBe(2);
      expect(extractResources(tmpl, 'AWS::Neptune::DBInstance').length).toBe(2);
    });
  });

  describe('Operational and network options', () => {
    it('cluster shall snapshot on deletion', () => {
      const tmpl = synthesizeTemplate();
      const resources = tmpl.Resources as Record<string, Record<string, unknown>>;
      const cluster = Object.values(resources).find(r => r.Type === 'AWS::Neptune::DBCluster');
      expect(cluster?.DeletionPolicy).toBe('Snapshot');
      expect(cluster?.UpdateReplacePolicy).toBe('Snapshot');
    });

    it('audit log group shall be retained on stack deletion and replacement', () => {
      const logGroups = extractResources(synthesizeTemplate(), 'AWS::Logs::LogGroup');
      expect(logGroups.length).toBeGreaterThan(0);
      for (const { resource } of logGroups) {
        const policies = resource as unknown as { DeletionPolicy?: string; UpdateReplacePolicy?: string };
        expect(policies.DeletionPolicy).toBe('Retain');
        expect(policies.UpdateReplacePolicy).toBe('Retain');
      }
    });

    it('audit logging stays on alongside user cluster parameters', () => {
      const tmpl = synthesizeTemplate({
        clusterOverrides: { clusterParameters: { neptune_lab_mode: 'ObjectIndex=enabled' } },
      });
      const params = extractResources(tmpl, 'AWS::Neptune::DBClusterParameterGroup')[0].resource.Properties.Parameters;
      expect(params).toEqual(
        expect.objectContaining({ neptune_enable_audit_log: '1', neptune_lab_mode: 'ObjectIndex=enabled' }),
      );
    });

    it('audit log retention shall default to 90 days and follow auditLogRetentionDays', () => {
      const retentionOf = (tmpl: Record<string, unknown>) =>
        extractResources(tmpl, 'AWS::Logs::LogGroup')[0].resource.Properties.RetentionInDays;
      expect(retentionOf(synthesizeTemplate())).toBe(90);
      expect(retentionOf(synthesizeTemplate({ clusterOverrides: { auditLogRetentionDays: 400 } }))).toBe(400);
    });

    it('autoMinorVersionUpgrade shall default to true and follow config', () => {
      const flagsOf = (tmpl: Record<string, unknown>) =>
        extractResources(tmpl, 'AWS::Neptune::DBInstance').map(i => i.resource.Properties.AutoMinorVersionUpgrade);
      expect(flagsOf(synthesizeTemplate({ instanceCount: 2 }))).toEqual([true, true]);
      expect(
        flagsOf(synthesizeTemplate({ instanceCount: 2, clusterOverrides: { autoMinorVersionUpgrade: false } })),
      ).toEqual([false, false]);
    });

    it('cluster shall depend on the audit log group so Neptune exports to the encrypted group', () => {
      const tmpl = synthesizeTemplate();
      const logGroupId = extractResources(tmpl, 'AWS::Logs::LogGroup')[0].logicalId;
      const resources = tmpl.Resources as Record<string, Record<string, unknown>>;
      const cluster = Object.values(resources).find(r => r.Type === 'AWS::Neptune::DBCluster');
      expect(cluster?.DependsOn).toEqual(expect.arrayContaining([logGroupId]));
    });

    it('alarms shall use the per-metric comparison operator and fixed evaluation settings', () => {
      const tmpl = synthesizeTemplate({
        clusterOverrides: {
          alarms: {
            cpuUtilizationThreshold: 75,
            freeableMemoryThreshold: 1073741824,
            volumeBytesUsedThreshold: 1099511627776,
          },
        },
      });
      const byMetric: Record<string, CfnProps> = Object.fromEntries(
        extractResources(tmpl, 'AWS::CloudWatch::Alarm').map(a => [
          String(a.resource.Properties.MetricName),
          a.resource.Properties,
        ]),
      );
      expect(byMetric.CPUUtilization.ComparisonOperator).toBe('GreaterThanThreshold');
      expect(byMetric.VolumeBytesUsed.ComparisonOperator).toBe('GreaterThanThreshold');
      expect(byMetric.FreeableMemory.ComparisonOperator).toBe('LessThanThreshold');
      Object.values(byMetric).forEach(props => {
        expect(props.Period).toBe(300);
        expect(props.EvaluationPeriods).toBe(3);
        expect(props.TreatMissingData).toBe('missing');
        expect(props.Statistic).toBe('Average');
      });
    });

    it('instances shall depend on the instance parameter group so deletion is ordered', () => {
      const tmpl = synthesizeTemplate({ instanceCount: 2 });
      const groupId = extractResources(tmpl, 'AWS::Neptune::DBParameterGroup')[0].logicalId;
      const resources = tmpl.Resources as Record<string, Record<string, unknown>>;
      const instances = Object.values(resources).filter(r => r.Type === 'AWS::Neptune::DBInstance');
      expect(instances.length).toBe(2);
      instances.forEach(instance => expect(instance.DependsOn).toEqual(expect.arrayContaining([groupId])));
    });

    it('instanceParameters shall apply to the shared instance parameter group', () => {
      const tmpl = synthesizeTemplate({
        instanceCount: 2,
        clusterOverrides: { instanceParameters: { neptune_query_timeout: '60000' } },
      });
      const groups = extractResources(tmpl, 'AWS::Neptune::DBParameterGroup');
      expect(groups.length).toBe(1);
      expect(asRecord(groups[0].resource.Properties.Parameters).neptune_query_timeout).toBe('60000');
    });

    it('egress shall be denied unless prefix lists are configured, then allowed on 443 only', () => {
      const egressOf = (tmpl: Record<string, unknown>) =>
        extractResources(tmpl, 'AWS::EC2::SecurityGroupEgress').map(e => e.resource.Properties);
      expect(egressOf(synthesizeTemplate())).toEqual([]);

      const rules = egressOf(
        synthesizeTemplate({ clusterOverrides: { securityGroup: { egressPrefixListIds: ['pl-0123456789abcdef0'] } } }),
      );
      expect(rules.length).toBe(1);
      expect(rules[0].DestinationPrefixListId).toBe('pl-0123456789abcdef0');
      expect(rules[0].IpProtocol).toBe('tcp');
      expect(rules[0].FromPort).toBe(443);
      expect(rules[0].ToPort).toBe(443);
    });

    it('CPU alarm shall default to an 80% threshold when alarms are configured without one', () => {
      const tmpl = synthesizeTemplate({ clusterOverrides: { alarms: { freeableMemoryThreshold: 1073741824 } } });
      const cpu = extractResources(tmpl, 'AWS::CloudWatch::Alarm')
        .map(a => a.resource.Properties)
        .filter(p => p.MetricName === 'CPUUtilization');
      expect(cpu.length).toBe(1);
      expect(cpu[0].Threshold).toBe(80);
    });

    it('alarm names shall follow MDAA naming', () => {
      const tmpl = synthesizeTemplate({ clusterOverrides: { alarms: { cpuUtilizationThreshold: 75 } } });
      const alarms = extractResources(tmpl, 'AWS::CloudWatch::Alarm');
      expect(alarms.length).toBe(1);
      const name = String(alarms[0].resource.Properties.AlarmName);
      ['test-org', 'test-env', 'test-domain', 'primary-alarm-cpu-utilization'].forEach(part =>
        expect(name).toContain(part),
      );
    });
  });
});
