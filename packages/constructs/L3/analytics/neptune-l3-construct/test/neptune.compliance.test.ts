/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { NeptuneL3Construct, NeptuneL3ConstructProps } from '../lib';

/**
 * CDK Nag Compliance Tests
 *
 * Validates: Requirements 12.1, 12.2, 12.3, 12.4
 *
 * Synthesizes the Neptune L3 construct with a representative configuration
 * exercising all features (multiple clusters, multiple instances, security group,
 * associated role refs, alarms) and asserts zero CDK Nag errors across
 * AWS Solutions, NIST 800-53 R5, HIPAA Security, and PCI-DSS rulesets.
 */

describe('Neptune CDK Nag Compliance', () => {
  const testApp = new MdaaTestApp();
  const roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);

  const props: NeptuneL3ConstructProps = {
    naming: testApp.naming,
    roleHelper,
    clusters: {
      graph: {
        engineVersion: '1.3.2.1',
        backupRetentionDays: 7,
        deletionProtection: true,
        queryTimeoutMs: 120000,
        instances: {
          writer: { instanceClass: 'db.r6g.large' },
          reader: { instanceClass: 'db.r6g.large' },
        },
        vpcId: 'vpc-0abc123def456',
        subnetIds: ['subnet-0abc123def456', 'subnet-0def789abc012'],
        securityGroup: {
          ingressCidrBlocks: ['10.0.0.0/16'],
          ingressSecurityGroupIds: ['sg-0a1b2c3d4e5f6a7b8'],
          egressPrefixListIds: ['pl-0123456789abcdef0'],
        },
        bulkLoaderRoleRefs: [{ arn: 'arn:test-partition:iam::test-account:role/neptune-bulk-loader' }],
        exportRoleRefs: [{ arn: 'arn:test-partition:iam::test-account:role/neptune-export' }],
        alarms: {
          cpuUtilizationThreshold: 80,
          freeableMemoryThreshold: 1073741824,
          snsTopicArn: 'arn:test-partition:sns:test-region:test-account:test-alerts',
        },
      },
      analytics: {
        engineVersion: '1.3.2.1',
        vpcId: 'vpc-0abc123def456',
        subnetIds: ['subnet-0abc123def456', 'subnet-0def789abc012'],
        serverless: { minCapacity: 2.5, maxCapacity: 128 },
        instances: {
          serverless: { instanceClass: 'db.serverless' },
        },
      },
    },
  };

  new NeptuneL3Construct(testApp.testStack, 'Neptune', props);

  // checkCdkNagCompliance runs all four rulesets (AWS Solutions, NIST 800-53 R5, HIPAA, PCI-DSS)
  // and asserts zero unsuppressed errors, plus verifies CDK Nag is active
  testApp.checkCdkNagCompliance(testApp.testStack);

  // Explicit assertions on the security controls the construct enforces, so the compliance
  // posture is visible in this test rather than only implied by a clean CDK Nag run.
  describe('security controls', () => {
    const template = Template.fromStack(testApp.testStack);

    it('encrypts every cluster with its customer-managed key and enables IAM auth and audit export', () => {
      template.resourceCountIs('AWS::Neptune::DBCluster', 2);
      template.allResourcesProperties('AWS::Neptune::DBCluster', {
        StorageEncrypted: true,
        KmsKeyId: { 'Fn::GetAtt': [Match.stringLikeRegexp('neptunekey'), 'Arn'] },
        IamAuthEnabled: true,
        EnableCloudwatchLogsExports: ['audit'],
        DeletionProtection: true,
      });
      template.allResources('AWS::Neptune::DBCluster', {
        DeletionPolicy: 'Snapshot',
        UpdateReplacePolicy: 'Snapshot',
      });
    });

    it('rotates every customer-managed key', () => {
      expect(Object.keys(template.findResources('AWS::KMS::Key')).length).toBe(2);
      template.allResourcesProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    });

    it('encrypts every audit log group and sets a finite retention', () => {
      expect(Object.keys(template.findResources('AWS::Logs::LogGroup')).length).toBe(2);
      template.allResourcesProperties('AWS::Logs::LogGroup', {
        LogGroupName: Match.stringLikeRegexp('^/aws/neptune/.+/audit$'),
        KmsKeyId: Match.anyValue(),
        RetentionInDays: Match.anyValue(),
      });
    });

    it('allows ingress only on 8182 and never from an unrestricted CIDR', () => {
      const ingress = Object.values(template.findResources('AWS::EC2::SecurityGroupIngress'));
      expect(ingress.length).toBeGreaterThan(0);
      ingress.forEach(rule => {
        expect(rule.Properties.FromPort).toBe(8182);
        expect(rule.Properties.ToPort).toBe(8182);
        expect(['0.0.0.0/0', '::/0']).not.toContain(rule.Properties.CidrIp ?? rule.Properties.CidrIpv6);
      });
    });

    it('allows egress only on HTTPS to the configured prefix list', () => {
      const egress = Object.values(template.findResources('AWS::EC2::SecurityGroupEgress'));
      expect(egress.length).toBe(1);
      expect(egress[0].Properties).toMatchObject({
        DestinationPrefixListId: 'pl-0123456789abcdef0',
        IpProtocol: 'tcp',
        FromPort: 443,
        ToPort: 443,
      });
    });
  });
});
