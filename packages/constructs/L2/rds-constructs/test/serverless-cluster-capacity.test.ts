/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { MdaaRole } from '@aws-mdaa/iam-constructs';
import { Duration, Lazy, Stack } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { SecurityGroup, Subnet, Vpc } from 'aws-cdk-lib/aws-ec2';
import { ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import * as rds from 'aws-cdk-lib/aws-rds';
import { MdaaRdsServerlessCluster, MdaaRdsServerlessClusterProps } from '../lib';

type ClusterOverrides = Partial<Omit<MdaaRdsServerlessClusterProps, 'naming' | 'monitoringRole' | 'encryptionKey'>>;

const SCALING_DEPRECATED = Match.stringLikeRegexp("The 'scaling' prop is deprecated");

function buildClusterStack(overrides: ClusterOverrides = {}): Stack {
  const testApp = new MdaaTestApp();
  const stack = testApp.testStack;
  const vpc = Vpc.fromVpcAttributes(stack, 'test-vpc', {
    vpcId: 'test-vpc-id',
    availabilityZones: ['test-az'],
    privateSubnetIds: ['test-subnet-id'],
  });
  const props: MdaaRdsServerlessClusterProps = {
    naming: testApp.naming,
    engine: 'aurora-postgresql',
    engineVersion: rds.AuroraPostgresEngineVersion.of('16.13', '16'),
    monitoringRole: new MdaaRole(stack, 'monitoring-role', {
      naming: testApp.naming,
      roleName: 'test-monitoring-role',
      assumedBy: new ServicePrincipal('monitoring.rds.amazonaws.com'),
    }),
    clusterIdentifier: 'test-cluster',
    masterUsername: 'postgres',
    encryptionKey: MdaaKmsKey.fromKeyArn(stack, 'test-key', 'arn:test-partition:kms:test-region:test-account:key/k'),
    vpc,
    vpcSubnets: { subnets: [Subnet.fromSubnetId(stack, 'test-subnet', 'test-subnet-id')] },
    securityGroups: [new SecurityGroup(stack, 'test-sg', { vpc })],
    port: 15530,
    ...overrides,
  };
  new MdaaRdsServerlessCluster(stack, 'test-cluster', props);
  return stack;
}

function synthCluster(overrides: ClusterOverrides = {}): Template {
  return Template.fromStack(buildClusterStack(overrides));
}

function scalingConfig(template: Template): Record<string, unknown> {
  const clusters = Object.values(template.findResources('AWS::RDS::DBCluster'));
  expect(clusters).toHaveLength(1);
  return clusters[0].Properties.ServerlessV2ScalingConfiguration;
}

describe('MdaaRdsServerlessCluster readers', () => {
  test('creates one legacy reader when numberOfReaderInstances is unset', () => {
    const template = synthCluster();
    template.resourceCountIs('AWS::RDS::DBInstance', 2);
    const logicalIds = Object.keys(template.findResources('AWS::RDS::DBInstance'));
    expect(logicalIds.some(id => id.includes('clusterreaders'))).toBe(true);
  });

  test('creates a writer-only cluster when numberOfReaderInstances is 0', () => {
    synthCluster({ numberOfReaderInstances: 0 }).resourceCountIs('AWS::RDS::DBInstance', 1);
  });

  test('creates N readers when numberOfReaderInstances is N', () => {
    synthCluster({ numberOfReaderInstances: 3 }).resourceCountIs('AWS::RDS::DBInstance', 4);
  });

  test.each([-1, 1.5])('rejects numberOfReaderInstances %p', value => {
    expect(() => synthCluster({ numberOfReaderInstances: value })).toThrow(
      /numberOfReaderInstances must be a non-negative integer/,
    );
  });
});

describe('MdaaRdsServerlessCluster capacity and auto-pause', () => {
  test('defaults to 0.5 to 2 ACU without auto-pause', () => {
    expect(scalingConfig(synthCluster())).toEqual({ MinCapacity: 0.5, MaxCapacity: 2 });
  });

  test('defaults the auto-pause duration to 300 seconds at 0 ACU', () => {
    expect(scalingConfig(synthCluster({ minCapacity: 0 }))).toEqual({
      MinCapacity: 0,
      MaxCapacity: 2,
      SecondsUntilAutoPause: 300,
    });
  });

  test('uses an explicit auto-pause duration at 0 ACU', () => {
    const template = synthCluster({ minCapacity: 0, maxCapacity: 4, autoPauseDuration: Duration.seconds(600) });
    expect(scalingConfig(template)).toEqual({ MinCapacity: 0, MaxCapacity: 4, SecondsUntilAutoPause: 600 });
  });

  test('rejects an auto-pause duration when minCapacity is above 0', () => {
    expect(() => synthCluster({ minCapacity: 0.5, autoPauseDuration: Duration.seconds(600) })).toThrow(
      /autoPauseDuration requires minCapacity 0, got 0.5/,
    );
  });

  test('allows an auto-pause duration when minCapacity is an unresolved token', () => {
    const template = synthCluster({
      minCapacity: Lazy.number({ produce: () => 0 }),
      autoPauseDuration: Duration.seconds(600),
    });
    expect(scalingConfig(template)).toEqual({ MinCapacity: 0, MaxCapacity: 2, SecondsUntilAutoPause: 600 });
  });

  test('rejects 0 ACU on an engine version without auto-pause support', () => {
    expect(() =>
      synthCluster({ engineVersion: rds.AuroraPostgresEngineVersion.of('15.4', '15'), minCapacity: 0 }),
    ).toThrow(/auto-pause feature is not supported/);
  });

  test('does not warn about the deprecated scaling prop when it is unset', () => {
    const stack = buildClusterStack({ minCapacity: 1, maxCapacity: 4 });
    expect(Annotations.fromStack(stack).findWarning('*', SCALING_DEPRECATED)).toHaveLength(0);
  });
});

describe('MdaaRdsServerlessCluster deprecated scaling prop', () => {
  const legacyScaling = { minCapacity: rds.AuroraCapacityUnit.ACU_1, maxCapacity: rds.AuroraCapacityUnit.ACU_4 };

  test('still applies its capacity and warns that it is deprecated', () => {
    const stack = buildClusterStack({ scaling: legacyScaling });
    expect(scalingConfig(Template.fromStack(stack))).toEqual({ MinCapacity: 1, MaxCapacity: 4 });
    Annotations.fromStack(stack).hasWarning('*', SCALING_DEPRECATED);
  });

  test('falls back to the default capacity for unset scaling values', () => {
    expect(scalingConfig(synthCluster({ scaling: {} }))).toEqual({ MinCapacity: 0.5, MaxCapacity: 2 });
  });

  test.each<[string, ClusterOverrides]>([
    ['minCapacity', { minCapacity: 0.5 }],
    ['maxCapacity', { maxCapacity: 8 }],
    ['autoPauseDuration', { autoPauseDuration: Duration.seconds(600) }],
  ])('rejects scaling combined with %s', (_name, overrides) => {
    expect(() => synthCluster({ scaling: legacyScaling, ...overrides })).toThrow(
      /the deprecated 'scaling' prop can't be combined with minCapacity, maxCapacity or autoPauseDuration/,
    );
  });
});
