/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { MdaaLambdaFunction } from '@aws-mdaa/lambda-constructs';
import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  MdaaTestApp,
} from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { AuroraCapacityUnit } from 'aws-cdk-lib/aws-rds';
import { BedrockKnowledgeBaseL3Construct } from '../lib';

jest.mock('@aws-mdaa/ai-helper', () => ({
  resolveModelArn: jest.fn(
    (modelIdentifier: string, partition: string, region: string) =>
      `arn:${partition}:bedrock:${region}::foundation-model/${modelIdentifier}`,
  ),
}));

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('Bedrock Knowledge Base log-write grants with %s', (_label, namingFor) => {
  test('the auto-sync Lambda role grant matches its function, past the 64-character name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    const kmsKey = new MdaaKmsKey(testApp.testStack, 'TestKey', { naming });
    new BedrockKnowledgeBaseL3Construct(testApp.testStack, 'test-kb-sync-log-grants', {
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
      roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
      naming,
    });
    const template = Template.fromStack(testApp.testStack).toJSON();

    const syncFunctionName = MdaaLambdaFunction.resolveFunctionName(naming, 'test-kb-sync-testSync-sync');
    expect(JSON.stringify(template)).toContain(`"FunctionName":"${syncFunctionName}"`);
    expect(JSON.stringify(template)).toContain(`/aws/lambda/${syncFunctionName}*`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});
