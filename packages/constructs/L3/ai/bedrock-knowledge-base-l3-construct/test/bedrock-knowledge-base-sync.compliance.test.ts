/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { AuroraCapacityUnit } from 'aws-cdk-lib/aws-rds';
import { BedrockKnowledgeBaseL3Construct } from '../lib';

jest.mock('@aws-mdaa/ai-helper', () => ({
  resolveModelArn: jest.fn(
    (modelIdentifier: string, partition: string, region: string) =>
      `arn:${partition}:bedrock:${region}::foundation-model/${modelIdentifier}`,
  ),
}));

describe('Bedrock Knowledge Base auto-sync Compliance', () => {
  const testApp = new MdaaTestApp();
  const kmsKey = new MdaaKmsKey(testApp.testStack, 'TestKey', { naming: testApp.naming });

  // enableSync with no syncLambdaRoleArn, so the construct creates the sync Lambda's role and policy.
  new BedrockKnowledgeBaseL3Construct(testApp.testStack, 'test-kb-sync-compliance', {
    kbName: 'test-kb-sync',
    kbConfig: {
      role: { arn: 'arn:test-partition:iam::test-account:role/kb-execution-role', name: 'kb-execution-role' },
      vectorStore: 'test-vector-store',
      s3DataSources: {
        testSync: { bucketName: 'test-docs-bucket', prefix: 'docs/', enableSync: true },
      },
      embeddingModel: 'amazon.titan-embed-text-v2:0',
      vectorFieldSize: 1024,
      supplementalBucketName: 'test-supplemental-bucket',
    },
    vectorStoreConfig: {
      vpcId: 'test-vpc-id',
      subnetIds: ['test-subnet-1', 'test-subnet-2'],
      minCapacity: AuroraCapacityUnit.ACU_2,
      maxCapacity: AuroraCapacityUnit.ACU_16,
    },
    kmsKey,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    naming: testApp.naming,
  });

  testApp.checkCdkNagCompliance(testApp.testStack);
});
