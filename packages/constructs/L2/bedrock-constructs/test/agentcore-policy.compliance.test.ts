/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { MdaaAgentcorePolicy, PolicyEnforcementMode, PolicyValidationMode } from '../lib';

const POLICY_ENGINE_ID = 'my-policy-engine-a1b2c3d4e5';

describe('MdaaAgentcorePolicy Compliance Tests', () => {
  describe('LOG_ONLY policy', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new MdaaAgentcorePolicy(stack, 'compliant-log-only-policy', {
      naming: testApp.naming,
      policyName: 'allow-read-tools',
      policyEngineId: POLICY_ENGINE_ID,
      cedarStatement: 'permit (principal, action, resource);',
      enforcementMode: PolicyEnforcementMode.LOG_ONLY,
      description: 'Permits read-only tool calls for any authenticated caller',
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('ACTIVE policy with validationMode', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new MdaaAgentcorePolicy(stack, 'compliant-active-policy', {
      naming: testApp.naming,
      policyName: 'deny-prod-mutations',
      policyEngineId: POLICY_ENGINE_ID,
      cedarStatement:
        'forbid (principal, action in AgentCore::Action::"Mutate", resource) when { resource.tags.has("env") && resource.tags["env"] == "prod" };',
      enforcementMode: PolicyEnforcementMode.ACTIVE,
      validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS,
    });

    testApp.checkCdkNagCompliance(stack);
  });
});
