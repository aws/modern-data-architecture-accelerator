/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { SecurityGroup, Subnet, Vpc } from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import { MdaaRdsServerlessCluster } from '../lib';
import { MdaaRole } from '@aws-mdaa/iam-constructs';
import { ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { MdaaParamAndOutput } from '@aws-mdaa/construct';

const clusterIdentifier = 'test-cluster';

function buildTemplate(enableIamDatabaseAuthentication?: boolean): { template: Template; testApp: MdaaTestApp } {
  const { testApp } = buildClusters([clusterIdentifier], {}, enableIamDatabaseAuthentication);
  return { template: Template.fromStack(testApp.testStack), testApp };
}

function buildClusters(
  clusterIdentifiers: string[],
  context: { [key: string]: string },
  enableIamDatabaseAuthentication?: boolean,
): { testApp: MdaaTestApp; clusters: { [clusterIdentifier: string]: MdaaRdsServerlessCluster } } {
  const testApp = new MdaaTestApp(context);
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
  const testSecurityGroup = new SecurityGroup(stack, 'test-security-group', { vpc: testVpc });
  const monitoringRole = new MdaaRole(stack, 'test-monitoring-role', {
    naming: testApp.naming,
    roleName: 'test-cluster-enhanced-monitoring-role',
    assumedBy: new ServicePrincipal('monitoring.rds.amazonaws.com'),
  });

  const clusters = Object.fromEntries(
    clusterIdentifiers.map((id, index) => [
      id,
      new MdaaRdsServerlessCluster(stack, index == 0 ? 'test-serverless-cluster' : `test-serverless-cluster-${id}`, {
        naming: testApp.naming,
        engine: 'aurora-postgresql',
        monitoringRole,
        engineVersion: rds.AuroraPostgresEngineVersion.VER_16_4,
        clusterIdentifier: id,
        masterUsername: 'postgres',
        encryptionKey: testKey,
        vpc: testVpc,
        securityGroups: [testSecurityGroup],
        vpcSubnets: { subnets: [testSubnet] },
        port: 15432,
        enableIamDatabaseAuthentication,
      }),
    ]),
  );
  return { testApp, clusters };
}

describe('MdaaRdsServerlessCluster params and outputs', () => {
  const exportId = clusterIdentifier.replace(/\W/g, '');

  test('publishes reader endpoint SSM param and output from ReadEndpoint.Address and the cluster port', () => {
    const { template, testApp } = buildTemplate();
    const clusterId = Object.keys(template.findResources('AWS::RDS::DBCluster'))[0];
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Name: testApp.naming.ssmPath(`cluster/${clusterIdentifier}/reader-endpoint`),
      Value: {
        'Fn::Join': [
          '',
          [{ 'Fn::GetAtt': [clusterId, 'ReadEndpoint.Address'] }, ':', { 'Fn::GetAtt': [clusterId, 'Endpoint.Port'] }],
        ],
      },
    });
    template.hasOutput('*', {
      Export: { Name: testApp.naming.exportName(`cluster:${exportId}:reader-endpoint`) },
    });
  });

  test('publishes resource ID SSM param and output from DBClusterResourceId', () => {
    const { template, testApp } = buildTemplate();
    const clusterId = Object.keys(template.findResources('AWS::RDS::DBCluster'))[0];
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Name: testApp.naming.ssmPath(`cluster/${clusterIdentifier}/resource-id`),
      Value: { 'Fn::GetAtt': [clusterId, 'DBClusterResourceId'] },
    });
    template.hasOutput('*', {
      Export: { Name: testApp.naming.exportName(`cluster:${exportId}:resource-id`) },
    });
  });

  test('publishes resource ID even when IAM database authentication is disabled', () => {
    const { template, testApp } = buildTemplate(false);
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      EnableIAMDatabaseAuthentication: false,
    });
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: testApp.naming.ssmPath(`cluster/${clusterIdentifier}/resource-id`),
    });
  });

  test('keeps the existing endpoint and secret name params unchanged', () => {
    const { template, testApp } = buildTemplate();
    const clusterId = Object.keys(template.findResources('AWS::RDS::DBCluster'))[0];
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: testApp.naming.ssmPath(`cluster/${clusterIdentifier}/endpoint`),
      Value: {
        'Fn::Join': [
          '',
          [{ 'Fn::GetAtt': [clusterId, 'Endpoint.Address'] }, ':', { 'Fn::GetAtt': [clusterId, 'Endpoint.Port'] }],
        ],
      },
    });
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: testApp.naming.ssmPath(`cluster-secret/${clusterIdentifier}/name`),
    });
    // The cluster publishes exactly endpoint, reader-endpoint, resource-id and secret name
    const clusterParamNames: string[] = Object.values(template.findResources('AWS::SSM::Parameter'))
      .map(param => param.Properties.Name)
      .filter(name => name.includes(`/${clusterIdentifier}/`))
      .sort();
    expect(clusterParamNames).toEqual(
      [
        `cluster/${clusterIdentifier}/endpoint`,
        `cluster/${clusterIdentifier}/reader-endpoint`,
        `cluster/${clusterIdentifier}/resource-id`,
        `cluster-secret/${clusterIdentifier}/name`,
      ]
        .map(path => testApp.naming.ssmPath(path))
        .sort(),
    );
  });
});

describe('MdaaRdsServerlessCluster params under @aws-mdaa/legacyParamScope', () => {
  const legacyContext = { [MdaaParamAndOutput.LEGACY_PARAM_SCOPE_CONTEXT_KEY]: 'true' };
  // 'main' + 'reader-endpoint' and 'main-reader' + 'endpoint' share the ID cluster-main-reader-endpoint.
  // 'main-resource' is a control: 'resource-id' has no clash of its own, as no existing cluster param is named 'id'.
  const clusterIdentifiers = ['main', 'main-reader', 'main-resource'];

  test('synthesizes clusters X, X-reader and X-resource in one stack with every param and export', () => {
    const { testApp } = buildClusters(clusterIdentifiers, legacyContext);
    const template = Template.fromStack(testApp.testStack);
    const paramNames = Object.values(template.findResources('AWS::SSM::Parameter'))
      .map(param => param.Properties.Name as string)
      .filter(name => /\/cluster(-secret)?\//.test(name))
      .sort();
    const expectedPaths = clusterIdentifiers.flatMap(id => [
      `cluster/${id}/endpoint`,
      `cluster/${id}/reader-endpoint`,
      `cluster/${id}/resource-id`,
      `cluster-secret/${id}/name`,
    ]);
    expect(paramNames).toEqual(expectedPaths.map(path => testApp.naming.ssmPath(path)).sort());
    const exportNames = Object.values(template.findOutputs('*'))
      .map(output => output.Export?.Name as string)
      .filter(name => /:cluster(-secret)?:/.test(name))
      .sort();
    expect(exportNames).toEqual(
      clusterIdentifiers
        .flatMap(id =>
          ['endpoint', 'reader-endpoint', 'resource-id'].map(name => `cluster:${id.replace(/\W/g, '')}:${name}`),
        )
        .concat(clusterIdentifiers.map(id => `cluster-secret:${id.replace(/\W/g, '')}:name`))
        .map(name => testApp.naming.exportName(name))
        .sort(),
    );
  });

  test('keeps existing params in the legacy stack scope and new params under their cluster', () => {
    const { testApp, clusters } = buildClusters(clusterIdentifiers, legacyContext);
    const stack = testApp.testStack;
    for (const id of clusterIdentifiers) {
      // Existing params: same construct ID and parent (the stack) as before, so their logical IDs do not change.
      expect(stack.node.tryFindChild(`cluster-${id}-endpoint`)).toBeInstanceOf(MdaaParamAndOutput);
      expect(stack.node.tryFindChild(`cluster-secret-${id}-name`)).toBeInstanceOf(MdaaParamAndOutput);
      // New params: never placed in the shared legacy scope.
      expect(clusters[id].node.tryFindChild(`cluster-${id}-reader-endpoint`)).toBeInstanceOf(MdaaParamAndOutput);
      expect(clusters[id].node.tryFindChild(`cluster-${id}-resource-id`)).toBeInstanceOf(MdaaParamAndOutput);
    }
  });

  test('keeps the logical IDs of the existing endpoint and secret name params', () => {
    const { testApp } = buildClusters([clusterIdentifier], legacyContext);
    const template = Template.fromStack(testApp.testStack);
    const logicalIdOf = (path: string): string[] =>
      Object.entries(template.findResources('AWS::SSM::Parameter'))
        .filter(([, param]) => param.Properties.Name == testApp.naming.ssmPath(path))
        .map(([logicalId]) => logicalId);
    expect(logicalIdOf(`cluster/${clusterIdentifier}/endpoint`)).toEqual(['clustertestclusterendpointssm2EF46118']);
    expect(logicalIdOf(`cluster-secret/${clusterIdentifier}/name`)).toEqual([
      'clustersecrettestclusternamessm893CFF59',
    ]);
  });
});
