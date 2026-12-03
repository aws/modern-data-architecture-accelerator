/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Token } from 'aws-cdk-lib';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { ClusterConfig, NeptuneL3Construct, NeptuneL3ConstructProps } from '../lib';

/**
 * Constructor input-validation / error-handling tests for the Neptune L3 construct.
 */

// Network placement shared by every test cluster.
const NETWORK = { vpcId: 'vpc-0abc123def456', subnetIds: ['subnet-0abc123def456', 'subnet-0def789abc012'] };

function buildProps(overrides: Partial<NeptuneL3ConstructProps> = {}): {
  app: MdaaTestApp;
  props: NeptuneL3ConstructProps;
} {
  const app = new MdaaTestApp();
  const roleHelper = new MdaaRoleHelper(app.testStack, app.naming);
  const props: NeptuneL3ConstructProps = {
    naming: app.naming,
    roleHelper,
    clusters: {
      primary: {
        ...NETWORK,
        engineVersion: '1.3.2.1',
        instances: { writer: { instanceClass: 'db.r6g.large' } },
      },
    },
    ...overrides,
  };
  return { app, props };
}

function propsWithCluster(cluster: Partial<ClusterConfig>) {
  return buildProps({
    clusters: {
      primary: {
        ...NETWORK,
        engineVersion: '1.3.2.1',
        instances: { writer: { instanceClass: 'db.r6g.large' } },
        ...cluster,
      },
    },
  });
}

describe('Neptune L3 constructor exceptions', () => {
  describe('parameterGroupFamilyForEngineVersion', () => {
    it('throws for an unrecognized engine version string', () => {
      const { app, props } = buildProps({
        clusters: {
          primary: {
            ...NETWORK,
            engineVersion: 'not-a-version',
            instances: { writer: { instanceClass: 'db.r6g.large' } },
          },
        },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/not a recognized version string/);
    });

    it('throws for an empty engine version string', () => {
      const { app, props } = buildProps({
        clusters: {
          primary: { ...NETWORK, engineVersion: '', instances: { writer: { instanceClass: 'db.r6g.large' } } },
        },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/not a recognized version string/);
    });

    it('does not throw for a valid engine version string', () => {
      const { app, props } = buildProps();
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });

    it('derives the family from the engine major.minor', () => {
      const { app, props } = buildProps({
        clusters: {
          primary: { ...NETWORK, engineVersion: '1.4.1.0', instances: { writer: { instanceClass: 'db.r6g.large' } } },
        },
      });
      const construct = new NeptuneL3Construct(app.testStack, 'Neptune', props);
      expect(construct.clusters.primary.clusterParameterGroup.family).toBe('neptune1.4');
    });
  });

  describe('unrestricted ingress CIDR validation', () => {
    function propsWithIngressCidrs(ingressCidrBlocks: string[]) {
      return buildProps({
        clusters: {
          primary: {
            ...NETWORK,
            engineVersion: '1.3.2.1',
            instances: { writer: { instanceClass: 'db.r6g.large' } },
            securityGroup: { ingressCidrBlocks },
          },
        },
      });
    }

    it('throws for an IPv4 unrestricted ingress CIDR', () => {
      const { app, props } = propsWithIngressCidrs(['0.0.0.0/0']);
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /unrestricted CIDR '0\.0\.0\.0\/0'/,
      );
    });

    it('throws for an IPv6 unrestricted ingress CIDR', () => {
      const { app, props } = propsWithIngressCidrs(['::/0']);
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/unrestricted CIDR '::\/0'/);
    });

    it('throws when an unrestricted CIDR is mixed with restricted ones', () => {
      const { app, props } = propsWithIngressCidrs(['10.0.0.0/16', '0.0.0.0/0']);
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/unrestricted CIDR/);
    });

    it('passes an unresolved (token) ingress CIDR through for CDK Nag to check', () => {
      const { app, props } = propsWithIngressCidrs([Token.asString({ Ref: 'ClientCidrParam' })]);
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });

    it('does not throw for restricted ingress CIDRs', () => {
      const { app, props } = propsWithIngressCidrs(['10.0.0.0/16', '192.168.1.0/24']);
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });
  });

  describe('parameterGroupFamily resolution', () => {
    // Stands in for an engineVersion supplied as an ssm: reference, which is a token at synth time.
    const tokenEngineVersion = Token.asString({ Ref: 'EngineVersionParam' });

    it('throws when engineVersion is a token and parameterGroupFamily is omitted', () => {
      const { app, props } = propsWithCluster({ ...NETWORK, engineVersion: tokenEngineVersion });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/Set parameterGroupFamily/);
    });

    it('uses parameterGroupFamily when engineVersion is a token', () => {
      const { app, props } = propsWithCluster({
        ...NETWORK,
        engineVersion: tokenEngineVersion,
        parameterGroupFamily: 'neptune1.4',
      });
      const construct = new NeptuneL3Construct(app.testStack, 'Neptune', props);
      expect(construct.clusters.primary.clusterParameterGroup.family).toBe('neptune1.4');
      expect(construct.clusters.primary.instanceParameterGroup.family).toBe('neptune1.4');
    });

    it('throws when parameterGroupFamily disagrees with a literal engineVersion', () => {
      const { app, props } = propsWithCluster({
        ...NETWORK,
        engineVersion: '1.3.2.1',
        parameterGroupFamily: 'neptune1.4',
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/does not match engineVersion/);
    });

    it('skips the format check when parameterGroupFamily is a token', () => {
      const { app, props } = propsWithCluster({ parameterGroupFamily: Token.asString({ Ref: 'FamilyParam' }) });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });

    it('throws for a malformed parameterGroupFamily', () => {
      const { app, props } = propsWithCluster({ parameterGroupFamily: 'neptune-1.3' });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /parameterGroupFamily .* is not valid/,
      );
    });
  });

  describe('cluster and instance name validation', () => {
    it('throws for a cluster name Neptune identifiers cannot carry', () => {
      const { app, props } = buildProps({
        clusters: {
          bad_name: { ...NETWORK, engineVersion: '1.3.2.1', instances: { writer: { instanceClass: 'db.r6g.large' } } },
        },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /may contain only letters, digits and hyphens/,
      );
    });

    it('throws for an instance name Neptune identifiers cannot carry', () => {
      const { app, props } = propsWithCluster({ instances: { 'reader.1': { instanceClass: 'db.r6g.large' } } });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /may contain only letters, digits and hyphens/,
      );
    });
  });

  describe('auditLogRetentionDays validation', () => {
    it('throws for a value CloudWatch Logs does not accept', () => {
      // 100 is not a CloudWatch Logs retention value; the cast mimics an untyped (JavaScript) caller.
      const { app, props } = propsWithCluster({ auditLogRetentionDays: 100 as RetentionDays });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /auditLogRetentionDays 100 is not a CloudWatch Logs retention value/,
      );
    });

    it('accepts a valid retention value', () => {
      const { app, props } = propsWithCluster({ auditLogRetentionDays: 365 });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });
  });

  describe('audit logging cannot be disabled', () => {
    it('throws when clusterParameters tries to turn audit logging off', () => {
      const { app, props } = propsWithCluster({ clusterParameters: { neptune_enable_audit_log: '0' } });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /cannot set neptune_enable_audit_log \(got '0'\)/,
      );
    });

    it("accepts clusterParameters that restate neptune_enable_audit_log: '1'", () => {
      const { app, props } = propsWithCluster({ clusterParameters: { neptune_enable_audit_log: '1' } });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });
  });

  describe('serverless validation', () => {
    const serverlessInstances = { writer: { instanceClass: 'db.serverless' } };

    it('throws when minCapacity exceeds maxCapacity', () => {
      const { app, props } = propsWithCluster({
        instances: serverlessInstances,
        serverless: { minCapacity: 16, maxCapacity: 8 },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /minCapacity \(16\) exceeds maxCapacity \(8\)/,
      );
    });

    it('throws for a non-positive capacity', () => {
      const { app, props } = propsWithCluster({
        instances: serverlessInstances,
        serverless: { minCapacity: 0, maxCapacity: 8 },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(/capacities must be positive/);
    });

    it('throws when a serverless cluster has a provisioned instance class', () => {
      const { app, props } = propsWithCluster({ serverless: { minCapacity: 1, maxCapacity: 8 } });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).toThrow(
        /instance 'writer' has class 'db.r6g.large'/,
      );
    });

    it('accepts a valid serverless cluster', () => {
      const { app, props } = propsWithCluster({
        instances: serverlessInstances,
        serverless: { minCapacity: 1, maxCapacity: 8 },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });

    it('passes an unresolved (token) instance class through on a serverless cluster', () => {
      const { app, props } = propsWithCluster({
        instances: { writer: { instanceClass: Token.asString({ Ref: 'InstanceClassParam' }) } },
        serverless: { minCapacity: 1, maxCapacity: 8 },
      });
      expect(() => new NeptuneL3Construct(app.testStack, 'Neptune', props)).not.toThrow();
    });
  });
});
