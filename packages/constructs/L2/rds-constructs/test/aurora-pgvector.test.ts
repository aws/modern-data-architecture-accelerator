/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template, Annotations, Match } from 'aws-cdk-lib/assertions';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { SecurityGroup, Subnet, Vpc } from 'aws-cdk-lib/aws-ec2';
import { MdaaAuroraPgVector } from '../lib';

type PgVectorOverrides = { engineVersion?: string; numberOfReaderInstances?: number };

function buildPgVectorStack(overrides: PgVectorOverrides = {}) {
  const testApp = new MdaaTestApp();
  const stack = testApp.testStack;

  const testKey = MdaaKmsKey.fromKeyArn(
    stack,
    'test-key',
    'arn:test-partition:kms:test-region:test-account:key/test-key',
  );
  const testVpc = Vpc.fromVpcAttributes(stack, 'test-vpc', {
    vpcId: 'test-vpc-id',
    availabilityZones: ['test-az'],
    privateSubnetIds: ['test-subnet-id'],
  });
  const testSubnet = Subnet.fromSubnetId(stack, 'test-subnet', 'test-subnet-id');
  const testSg = new SecurityGroup(stack, 'test-sg', { vpc: testVpc });

  new MdaaAuroraPgVector(stack, 'test-pgvector', {
    naming: testApp.naming,
    vpc: testVpc,
    subnets: { subnets: [testSubnet] },
    region: 'test-region',
    partition: 'test-partition',
    dbSecurityGroup: testSg,
    encryptionKey: testKey,
    clusterIdentifier: 'test-pgvector',
    ...overrides,
  });

  return stack;
}

function buildStack(overrides: PgVectorOverrides = {}) {
  return Template.fromStack(buildPgVectorStack(overrides));
}

describe('MdaaAuroraPgVector engine version', () => {
  test('defaults to 16.13 when not specified', () => {
    const template = buildStack();
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      EngineVersion: '16.13',
    });
  });

  test('uses specified engine version', () => {
    const template = buildStack({ engineVersion: '15.4' });
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      EngineVersion: '15.4',
    });
  });

  test('throws on invalid engine version format', () => {
    expect(() => buildStack({ engineVersion: 'banana' })).toThrow(
      "Invalid engineVersion format: 'banana'. Expected format: 'major.minor' (e.g., '16.13')",
    );
  });

  // eslint-disable-next-line jest/expect-expect
  test('warns when engine version is not recognized by CDK', () => {
    const app = new MdaaTestApp();
    const stack = app.testStack;
    const testKey = MdaaKmsKey.fromKeyArn(
      stack,
      'test-key',
      'arn:test-partition:kms:test-region:test-account:key/test-key',
    );
    const testVpc = Vpc.fromVpcAttributes(stack, 'test-vpc', {
      vpcId: 'test-vpc-id',
      availabilityZones: ['test-az'],
      privateSubnetIds: ['test-subnet-id'],
    });
    const testSubnet = Subnet.fromSubnetId(stack, 'test-subnet', 'test-subnet-id');
    const testSg = new SecurityGroup(stack, 'test-sg', { vpc: testVpc });
    new MdaaAuroraPgVector(stack, 'test-pgvector', {
      naming: app.naming,
      vpc: testVpc,
      subnets: { subnets: [testSubnet] },
      region: 'test-region',
      partition: 'test-partition',
      dbSecurityGroup: testSg,
      encryptionKey: testKey,
      clusterIdentifier: 'test-pgvector',
      engineVersion: '99.9',
    });
    Annotations.fromStack(stack).hasWarning('*', Match.stringLikeRegexp('not recognized by CDK'));
  });

  test('does not warn for a known CDK engine version', () => {
    const app = new MdaaTestApp();
    const stack = app.testStack;
    const testKey = MdaaKmsKey.fromKeyArn(
      stack,
      'test-key',
      'arn:test-partition:kms:test-region:test-account:key/test-key',
    );
    const testVpc = Vpc.fromVpcAttributes(stack, 'test-vpc', {
      vpcId: 'test-vpc-id',
      availabilityZones: ['test-az'],
      privateSubnetIds: ['test-subnet-id'],
    });
    const testSubnet = Subnet.fromSubnetId(stack, 'test-subnet', 'test-subnet-id');
    const testSg = new SecurityGroup(stack, 'test-sg', { vpc: testVpc });
    new MdaaAuroraPgVector(stack, 'test-pgvector', {
      naming: app.naming,
      vpc: testVpc,
      subnets: { subnets: [testSubnet] },
      region: 'test-region',
      partition: 'test-partition',
      dbSecurityGroup: testSg,
      encryptionKey: testKey,
      clusterIdentifier: 'test-pgvector',
      engineVersion: '15.4',
    });
    const warnings = Annotations.fromStack(stack).findWarning('*', Match.stringLikeRegexp('not recognized by CDK'));
    expect(warnings.length).toBe(0);
  });
});

describe('MdaaAuroraPgVector params and outputs', () => {
  // The construct re-enables the base-class SSM params/outputs (createParams/createOutputs
  // defaults), so the cluster endpoint and secret name are published for downstream discovery.
  const clusterIdentifier = 'test-pgvector';
  const naming = new MdaaTestApp().naming;

  test('publishes cluster endpoint SSM param', () => {
    const template = buildStack();
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Name: naming.ssmPath(`cluster/${clusterIdentifier}/endpoint`),
    });
  });

  test('publishes cluster secret name SSM param', () => {
    const template = buildStack();
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Name: naming.ssmPath(`cluster-secret/${clusterIdentifier}/name`),
    });
  });

  test('publishes cluster endpoint and secret name outputs', () => {
    const template = buildStack();
    // Export names strip non-word chars from the resourceId (test-pgvector -> testpgvector).
    const exportId = clusterIdentifier.replace(/\W/g, '');
    template.hasOutput('*', {
      Export: { Name: naming.exportName(`cluster:${exportId}:endpoint`) },
    });
    template.hasOutput('*', {
      Export: { Name: naming.exportName(`cluster-secret:${exportId}:name`) },
    });
  });

  test('publishes cluster reader endpoint SSM param as ReadEndpoint.Address:port', () => {
    const template = buildStack();
    const clusterId = Object.keys(template.findResources('AWS::RDS::DBCluster'))[0];
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Name: naming.ssmPath(`cluster/${clusterIdentifier}/reader-endpoint`),
      Value: {
        'Fn::Join': [
          '',
          [{ 'Fn::GetAtt': [clusterId, 'ReadEndpoint.Address'] }, ':', { 'Fn::GetAtt': [clusterId, 'Endpoint.Port'] }],
        ],
      },
    });
  });

  test('publishes cluster resource ID SSM param as DBClusterResourceId', () => {
    const template = buildStack();
    const clusterId = Object.keys(template.findResources('AWS::RDS::DBCluster'))[0];
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Name: naming.ssmPath(`cluster/${clusterIdentifier}/resource-id`),
      Value: { 'Fn::GetAtt': [clusterId, 'DBClusterResourceId'] },
    });
  });

  test('publishes cluster reader endpoint and resource ID outputs', () => {
    const template = buildStack();
    const exportId = clusterIdentifier.replace(/\W/g, '');
    template.hasOutput('*', {
      Export: { Name: naming.exportName(`cluster:${exportId}:reader-endpoint`) },
    });
    template.hasOutput('*', {
      Export: { Name: naming.exportName(`cluster:${exportId}:resource-id`) },
    });
  });
});

describe('MdaaAuroraPgVector reader instances', () => {
  test('creates 1 reader by default (writer + 1 reader = 2 instances)', () => {
    const template = buildStack();
    const instances = template.findResources('AWS::RDS::DBInstance');
    const serverless = Object.values(instances).filter(
      (i: Record<string, Record<string, string>>) => i.Properties?.DBInstanceClass === 'db.serverless',
    );
    expect(serverless.length).toBe(2);
  });

  test('creates 3 readers when numberOfReaderInstances is 3 (writer + 3 = 4 instances)', () => {
    const template = buildStack({ numberOfReaderInstances: 3 });
    const instances = template.findResources('AWS::RDS::DBInstance');
    const serverless = Object.values(instances).filter(
      (i: Record<string, Record<string, string>>) => i.Properties?.DBInstanceClass === 'db.serverless',
    );
    expect(serverless.length).toBe(4);
  });
});

describe('MdaaAuroraPgVector capacity', () => {
  test('defaults to 1 to 2 ACU without using the deprecated scaling prop', () => {
    const stack = buildPgVectorStack();
    const clusters = Object.values(Template.fromStack(stack).findResources('AWS::RDS::DBCluster'));
    expect(clusters.map(c => c.Properties.ServerlessV2ScalingConfiguration)).toEqual([
      { MinCapacity: 1, MaxCapacity: 2 },
    ]);
    const deprecationWarnings = Annotations.fromStack(stack).findWarning(
      '*',
      Match.stringLikeRegexp("The 'scaling' prop is deprecated"),
    );
    expect(deprecationWarnings).toHaveLength(0);
  });
});
