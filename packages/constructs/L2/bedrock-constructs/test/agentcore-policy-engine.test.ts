/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { MdaaAgentcorePolicyEngine, MdaaAgentcorePolicyEngineProps } from '../lib';

// Fixture ARN uses the mdaa-testing placeholder partition/region/account (test-partition /
// test-region / 111111111111) rather than real values, per the testing standard for
// region-bearing values.
const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:111111111111:key/1234abcd-12ab-34cd-56ef-1234567890ab';

function baseProps(
  testApp: MdaaTestApp,
  overrides: Partial<MdaaAgentcorePolicyEngineProps> = {},
): MdaaAgentcorePolicyEngineProps {
  return {
    naming: testApp.naming,
    policyEngineName: 'test-policy-engine',
    kmsKeyArn: KMS_KEY_ARN,
    ...overrides,
  };
}

describe('MdaaAgentcorePolicyEngine', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  test('creates exactly one policy engine with the resolved KMS ARN', () => {
    new MdaaAgentcorePolicyEngine(testApp.testStack, 'PolicyEngine', baseProps(testApp));
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::BedrockAgentCore::PolicyEngine', 1);
    template.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', {
      EncryptionKeyArn: KMS_KEY_ARN,
    });
  });

  test('MDAA-names and sanitizes the name to the underscore pattern (no hyphens), capped at 48 chars', () => {
    new MdaaAgentcorePolicyEngine(
      testApp.testStack,
      'PolicyEngine',
      baseProps(testApp, { policyEngineName: 'my-engine-01' }),
    );
    const template = Template.fromStack(testApp.testStack);
    const name = Object.values(template.findResources('AWS::BedrockAgentCore::PolicyEngine'))[0].Properties
      .Name as string;

    expect(name).not.toContain('-');
    // AWS::BedrockAgentCore::PolicyEngine Name pattern: ^[A-Za-z][A-Za-z0-9_]*$, max 48 - the
    // opposite charset from the Gateway Name pattern (hyphens, no underscores), so this guards
    // against accidentally reusing the gateway sanitizer.
    expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    expect(name.length).toBeLessThanOrEqual(48);

    // The MDAA naming prefix (org/env/domain/module from props.naming) must be applied to the
    // rendered Name, with every hyphen in it mapped to an underscore.
    expect(name.startsWith('test_org_test_env_test_domain_test_mod')).toBe(true);
  });

  test('throws when the sanitized name would not start with a letter', () => {
    // A name that sanitizes to a leading digit/underscore has no valid AgentCore Policy Engine
    // name charset ^[A-Za-z]... start - this should fail at synth, not deploy.
    const testAppWithDigitOrg = new MdaaTestApp({ org: '123org' });
    expect(
      () =>
        new MdaaAgentcorePolicyEngine(testAppWithDigitOrg.testStack, 'PolicyEngine', baseProps(testAppWithDigitOrg)),
    ).toThrow(/must start with a letter/);
  });

  test('throws when kmsKeyArn is empty (CMK is always required - compliance invariant)', () => {
    expect(
      () => new MdaaAgentcorePolicyEngine(testApp.testStack, 'PolicyEngine', baseProps(testApp, { kmsKeyArn: '' })),
    ).toThrow(/customer-managed KMS CMK/);
  });

  test('rejects a description outside 1-4096 characters', () => {
    expect(
      () =>
        new MdaaAgentcorePolicyEngine(
          testApp.testStack,
          'PolicyEngine',
          baseProps(testApp, { description: 'x'.repeat(4097) }),
        ),
    ).toThrow(/between 1 and 4096 characters/);
    expect(
      () => new MdaaAgentcorePolicyEngine(testApp.testStack, 'PolicyEngineB', baseProps(testApp, { description: '' })),
    ).toThrow(/between 1 and 4096 characters/);
  });

  test('renders a valid description onto the policy engine', () => {
    new MdaaAgentcorePolicyEngine(
      testApp.testStack,
      'PolicyEngine',
      baseProps(testApp, { description: 'Cedar authorization for gateway tool calls' }),
    );
    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', {
      Description: 'Cedar authorization for gateway tool calls',
    });
  });

  test('publishes SSM parameters for the engine arn and id, each sourced from the correct attribute', () => {
    new MdaaAgentcorePolicyEngine(testApp.testStack, 'PolicyEngine', baseProps(testApp));
    const params = Template.fromStack(testApp.testStack).findResources('AWS::SSM::Parameter');
    const paramValueFor = (suffix: string) =>
      JSON.stringify(
        Object.values(params).find(p => (p.Properties.Name as string).endsWith(`/${suffix}`))?.Properties.Value,
      );

    expect(paramValueFor('arn')).toContain('PolicyEngineArn');
    expect(paramValueFor('id')).toContain('PolicyEngineId');
  });
});
