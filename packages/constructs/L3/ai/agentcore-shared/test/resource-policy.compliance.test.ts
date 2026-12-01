/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { createAgentCoreEndpointResourcePolicy, createAgentCoreResourcePolicy } from '../lib';

const TEST_RESOURCE_ARN = 'arn:aws:bedrock-agentcore:test-region:test-account:runtime/my-runtime';
const TEST_VPC_ID = 'vpc-0123456789abcdef0';

describe('createAgentCoreResourcePolicy Compliance', () => {
  const testApp = new MdaaTestApp();

  createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
    resourceArn: TEST_RESOURCE_ARN,
    vpcId: TEST_VPC_ID,
  });
  createAgentCoreResourcePolicy(testApp.testStack, 'PrincipalPolicy', {
    resourceArn: TEST_RESOURCE_ARN,
    vpcId: TEST_VPC_ID,
    allowPrincipals: ['arn:aws:iam::123456789012:role/orchestrator-invoker'],
  });
  createAgentCoreEndpointResourcePolicy(testApp.testStack, 'EndpointPolicy', {
    endpointArn: `${TEST_RESOURCE_ARN}/runtime-endpoint/DEFAULT`,
    allowPrincipals: ['arn:aws:iam::123456789012:role/orchestrator-invoker'],
  });

  testApp.checkCdkNagCompliance(testApp.testStack);
});
