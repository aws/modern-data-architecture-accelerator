/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { join } from 'node:path';

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { BedrockAgentcorePolicyL3Construct, PolicyEnforcementMode, PolicyValidationMode } from '../lib';

const CEDAR_FILE = join(__dirname, 'fixtures', 'sample.cedar');

describe('BedrockAgentcorePolicyL3Construct Compliance Tests', () => {
  describe('module-created CMK, with policies in both enforcement modes', () => {
    const testApp = new MdaaTestApp();
    const roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);
    const stack = testApp.testStack;

    new BedrockAgentcorePolicyL3Construct(stack, 'compliant-policy', {
      naming: testApp.naming,
      roleHelper,
      dataAdminRoles: [{ name: 'Admin' }],
      policyEngine: { name: 'compliant-engine', description: 'Cedar authorization for gateway tool calls' },
      policies: {
        'allow-reads': {
          description: 'Permits read-only tool calls',
          cedarFile: CEDAR_FILE,
          enforcementMode: PolicyEnforcementMode.LOG_ONLY,
          validationMode: PolicyValidationMode.IGNORE_ALL_FINDINGS,
        },
        'deny-prod': {
          cedarFile: CEDAR_FILE,
          enforcementMode: PolicyEnforcementMode.ACTIVE,
          validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS,
        },
      },
    });

    testApp.checkCdkNagCompliance(stack);
  });
});
