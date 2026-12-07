/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { MdaaAgentcorePolicy, MdaaAgentcorePolicyProps, PolicyEnforcementMode, PolicyValidationMode } from '../lib';

const POLICY_ENGINE_ID = 'testPolicyEngine-a1b2c3d4e5';
const CEDAR_STATEMENT = 'permit (principal, action, resource);';

function baseProps(testApp: MdaaTestApp, overrides: Partial<MdaaAgentcorePolicyProps> = {}): MdaaAgentcorePolicyProps {
  return {
    naming: testApp.naming,
    policyName: 'test-policy',
    policyEngineId: POLICY_ENGINE_ID,
    cedarStatement: CEDAR_STATEMENT,
    enforcementMode: PolicyEnforcementMode.LOG_ONLY,
    ...overrides,
  };
}

describe('MdaaAgentcorePolicy', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  test('creates exactly one policy with the resolved engine id, Cedar statement, and enforcementMode', () => {
    new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp));
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::BedrockAgentCore::Policy', 1);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
      PolicyEngineId: POLICY_ENGINE_ID,
      EnforcementMode: 'LOG_ONLY',
      Definition: { Cedar: { Statement: CEDAR_STATEMENT } },
    });
  });

  test('MDAA-names and sanitizes the name to the underscore pattern (no hyphens), capped at 48 chars', () => {
    new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp, { policyName: 'my-policy-01' }));
    const template = Template.fromStack(testApp.testStack);
    const name = Object.values(template.findResources('AWS::BedrockAgentCore::Policy'))[0].Properties.Name as string;

    expect(name).not.toContain('-');
    // AWS::BedrockAgentCore::Policy Name pattern: ^[A-Za-z][A-Za-z0-9_]*$, max 48.
    expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    expect(name.length).toBeLessThanOrEqual(48);
    expect(name.startsWith('test_org_test_env_test_domain_test_mod')).toBe(true);
  });

  test('renders a Name containing the nameScope segment when nameScope is set', () => {
    new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp, { policyName: 'p', nameScope: 'g' }));
    const template = Template.fromStack(testApp.testStack);
    const name = Object.values(template.findResources('AWS::BedrockAgentCore::Policy'))[0].Properties.Name as string;

    expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    expect(name.length).toBeLessThanOrEqual(48);
    expect(name).toBe('test_org_test_env_test_domain_test_module_g_p');
  });

  test('the same policyName under two different nameScope values yields two different Names', () => {
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'PolicyA',
      baseProps(testApp, { nameScope: 'gw-one', createParams: false, createOutputs: false }),
    );
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'PolicyB',
      baseProps(testApp, { nameScope: 'gw-two', createParams: false, createOutputs: false }),
    );
    const template = Template.fromStack(testApp.testStack);
    const names = Object.values(template.findResources('AWS::BedrockAgentCore::Policy')).map(
      r => r.Properties.Name as string,
    );

    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  test('throws when enforcementMode is missing or outside the enum - no default is applied', () => {
    // enforcementMode is typed as the PolicyEnforcementMode enum (schema-validated); cast to
    // simulate an untyped/YAML caller omitting it or supplying a stray value. This is the central
    // compliance invariant: AWS's own CFN default for Policy.EnforcementMode is ACTIVE, so MDAA
    // must reject a missing value rather than letting it fall through to the service default.
    expect(
      () =>
        new MdaaAgentcorePolicy(
          testApp.testStack,
          'Policy',
          baseProps(testApp, { enforcementMode: undefined as unknown as PolicyEnforcementMode }),
        ),
    ).toThrow(/enforcementMode must be one of/);
    expect(
      () =>
        new MdaaAgentcorePolicy(
          testApp.testStack,
          'PolicyB',
          baseProps(testApp, { enforcementMode: 'ENFORCE' as unknown as PolicyEnforcementMode }),
        ),
    ).toThrow(/enforcementMode must be one of/);
  });

  test('renders ACTIVE enforcementMode onto the policy', () => {
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'Policy',
      baseProps(testApp, {
        enforcementMode: PolicyEnforcementMode.ACTIVE,
        validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS,
      }),
    );
    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', { EnforcementMode: 'ACTIVE' });
  });

  test('throws when policyEngineId is empty', () => {
    expect(
      () => new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp, { policyEngineId: '' })),
    ).toThrow(/must specify the policyEngineId/);
  });

  test('throws when the Cedar statement is empty or whitespace-only', () => {
    expect(
      () => new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp, { cedarStatement: '' })),
    ).toThrow(/non-empty Cedar statement/);
    expect(
      () => new MdaaAgentcorePolicy(testApp.testStack, 'PolicyB', baseProps(testApp, { cedarStatement: '   ' })),
    ).toThrow(/non-empty Cedar statement/);
  });

  test('rejects a description outside 1-4096 characters', () => {
    expect(
      () => new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp, { description: 'x'.repeat(4097) })),
    ).toThrow(/between 1 and 4096 characters/);
    expect(
      () => new MdaaAgentcorePolicy(testApp.testStack, 'PolicyB', baseProps(testApp, { description: '' })),
    ).toThrow(/between 1 and 4096 characters/);
  });

  test('renders a valid description onto the policy', () => {
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'Policy',
      baseProps(testApp, { description: 'Permits read-only tool calls' }),
    );
    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', { Description: 'Permits read-only tool calls' });
  });

  test('renders a valid validationMode onto the policy', () => {
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'Policy',
      baseProps(testApp, { validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS }),
    );
    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', { ValidationMode: 'FAIL_ON_ANY_FINDINGS' });
  });

  test('throws on an invalid validationMode', () => {
    expect(
      () =>
        new MdaaAgentcorePolicy(
          testApp.testStack,
          'Policy',
          // validationMode is the PolicyValidationMode enum (schema-validated); cast to exercise
          // the runtime backstop that guards untyped/YAML callers passing an out-of-range value.
          baseProps(testApp, { validationMode: 'STRICT' as unknown as PolicyValidationMode }),
        ),
    ).toThrow(/validationMode must be one of/);
  });

  test('throws when ACTIVE is combined with IGNORE_ALL_FINDINGS (an enforcing policy must not suppress analyzer findings)', () => {
    expect(
      () =>
        new MdaaAgentcorePolicy(
          testApp.testStack,
          'Policy',
          baseProps(testApp, {
            enforcementMode: PolicyEnforcementMode.ACTIVE,
            validationMode: PolicyValidationMode.IGNORE_ALL_FINDINGS,
          }),
        ),
    ).toThrow(/has enforcementMode ACTIVE but validationMode is "IGNORE_ALL_FINDINGS"/);
  });

  test('throws when ACTIVE is set with no validationMode at all (no silent default, same as enforcementMode)', () => {
    expect(
      () =>
        new MdaaAgentcorePolicy(
          testApp.testStack,
          'Policy',
          baseProps(testApp, { enforcementMode: PolicyEnforcementMode.ACTIVE }),
        ),
    ).toThrow(/has enforcementMode ACTIVE but validationMode is "unset"/);
  });

  test('allows LOG_ONLY combined with IGNORE_ALL_FINDINGS', () => {
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'Policy',
      baseProps(testApp, {
        enforcementMode: PolicyEnforcementMode.LOG_ONLY,
        validationMode: PolicyValidationMode.IGNORE_ALL_FINDINGS,
      }),
    );
    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
      EnforcementMode: 'LOG_ONLY',
      ValidationMode: 'IGNORE_ALL_FINDINGS',
    });
  });

  test('allows ACTIVE combined with FAIL_ON_ANY_FINDINGS', () => {
    new MdaaAgentcorePolicy(
      testApp.testStack,
      'Policy',
      baseProps(testApp, {
        enforcementMode: PolicyEnforcementMode.ACTIVE,
        validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS,
      }),
    );
    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
      EnforcementMode: 'ACTIVE',
      ValidationMode: 'FAIL_ON_ANY_FINDINGS',
    });
  });

  test('publishes SSM parameters for the policy arn and id, each sourced from the correct attribute', () => {
    new MdaaAgentcorePolicy(testApp.testStack, 'Policy', baseProps(testApp));
    const params = Template.fromStack(testApp.testStack).findResources('AWS::SSM::Parameter');
    const paramValueFor = (suffix: string) =>
      JSON.stringify(
        Object.values(params).find(p => (p.Properties.Name as string).endsWith(`/${suffix}`))?.Properties.Value,
      );

    expect(paramValueFor('arn')).toContain('PolicyArn');
    expect(paramValueFor('id')).toContain('PolicyId');
  });
});
