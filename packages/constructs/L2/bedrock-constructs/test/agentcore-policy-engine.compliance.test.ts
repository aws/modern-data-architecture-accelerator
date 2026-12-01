/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { MdaaAgentcorePolicyEngine } from '../lib';

// Input reference to an external resource - use the mdaa-testing placeholder partition/region/account
// (test-partition / test-region / 111111111111) per the testing standard for region-bearing values.
const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:111111111111:key/1234abcd-12ab-34cd-56ef-1234567890ab';

describe('MdaaAgentcorePolicyEngine Compliance Tests', () => {
  describe('CMK-encrypted policy engine', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new MdaaAgentcorePolicyEngine(stack, 'compliant-policy-engine', {
      naming: testApp.naming,
      policyEngineName: 'compliant-policy-engine',
      kmsKeyArn: KMS_KEY_ARN,
      description: 'Cedar authorization for gateway tool calls',
    });

    testApp.checkCdkNagCompliance(stack);
  });
});
