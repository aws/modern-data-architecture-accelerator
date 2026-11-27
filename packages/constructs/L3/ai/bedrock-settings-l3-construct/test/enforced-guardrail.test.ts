/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Token } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import {
  BedrockSettingsL3Construct,
  EnforcedGuardrailContentGuarding,
  EnforcedGuardrailProps,
  validateEnforcedGuardrail,
} from '../lib';

// A 12-digit account and an aws partition, because guardrailArn is format-checked at synth.
const GUARDRAIL_ARN = 'arn:aws:bedrock:test-region:123456789012:guardrail/abc123';
const ENFORCED_GUARDRAIL_TYPE = 'AWS::Bedrock::EnforcedGuardrailConfiguration';

function synth(enforcedGuardrail?: EnforcedGuardrailProps): MdaaTestApp {
  const testApp = new MdaaTestApp();
  new BedrockSettingsL3Construct(testApp.testStack, 'bedrock-settings', {
    enableAuditLoggingToS3: false,
    enableAuditLoggingToCloudwatch: true,
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    enforcedGuardrail,
  });
  return testApp;
}

function enforcedGuardrailProperties(template: Template): { [key: string]: unknown } {
  const resources = Object.values(template.findResources(ENFORCED_GUARDRAIL_TYPE));
  expect(resources).toHaveLength(1);
  return resources[0].Properties;
}

describe('BedrockSettingsL3Construct enforced guardrail', () => {
  test('creates no enforced guardrail configuration when enforcedGuardrail is not set', () => {
    const template = Template.fromStack(synth().testStack);
    template.resourceCountIs(ENFORCED_GUARDRAIL_TYPE, 0);
  });

  test('enforces the numbered version on every model, evaluating all content by default', () => {
    const properties = enforcedGuardrailProperties(
      Template.fromStack(synth({ guardrailArn: GUARDRAIL_ARN, version: '3' }).testStack),
    );

    expect(properties).toEqual({
      GuardrailIdentifier: GUARDRAIL_ARN,
      GuardrailVersion: '3',
      SelectiveContentGuarding: { System: 'COMPREHENSIVE', Messages: 'COMPREHENSIVE' },
    });
  });

  test.each([
    [
      'system prompts',
      { system: EnforcedGuardrailContentGuarding.SELECTIVE },
      { System: 'SELECTIVE', Messages: 'COMPREHENSIVE' },
    ],
    [
      'messages',
      { messages: EnforcedGuardrailContentGuarding.SELECTIVE },
      { System: 'COMPREHENSIVE', Messages: 'SELECTIVE' },
    ],
  ])('renders configured content guarding for %s', (_, selectiveContentGuarding, expected) => {
    const properties = enforcedGuardrailProperties(
      Template.fromStack(synth({ guardrailArn: GUARDRAIL_ARN, version: '3', selectiveContentGuarding }).testStack),
    );

    expect(properties.SelectiveContentGuarding).toEqual(expected);
  });

  test('enforces on all models except the excluded ones', () => {
    const properties = enforcedGuardrailProperties(
      Template.fromStack(
        synth({
          guardrailArn: GUARDRAIL_ARN,
          version: '3',
          excludedModels: ['anthropic.claude-3-haiku-20240307-v1:0', 'amazon.titan-embed-text-v2:0'],
        }).testStack,
      ),
    );

    expect(properties.ModelEnforcement).toEqual({
      IncludedModels: ['ALL'],
      ExcludedModels: ['anthropic.claude-3-haiku-20240307-v1:0', 'amazon.titan-embed-text-v2:0'],
    });
  });

  test('leaves model enforcement unset for an empty exclusion list', () => {
    const properties = enforcedGuardrailProperties(
      Template.fromStack(synth({ guardrailArn: GUARDRAIL_ARN, version: '3', excludedModels: [] }).testStack),
    );

    expect(properties.ModelEnforcement).toBeUndefined();
  });

  test('passes SSM references through to CloudFormation', () => {
    const properties = enforcedGuardrailProperties(
      Template.fromStack(
        synth({
          guardrailArn: '{{resolve:ssm:/org/gov/guard/guardrail/agent/arn}}',
          version: '{{resolve:ssm:/org/gov/guard/guardrail/agent/version}}',
        }).testStack,
      ),
    );

    expect(properties).toEqual(
      expect.objectContaining({
        GuardrailIdentifier: '{{resolve:ssm:/org/gov/guard/guardrail/agent/arn}}',
        GuardrailVersion: '{{resolve:ssm:/org/gov/guard/guardrail/agent/version}}',
      }),
    );
  });

  describe('values unknown at synth', () => {
    test.each([
      [
        'the placeholder of an SSM lookup not yet in context',
        {
          guardrailArn: 'dummy-value-for-/org/gov/guard/guardrail/agent/arn',
          version: 'dummy-value-for-/org/gov/guard/guardrail/agent/version',
          excludedModels: ['dummy-value-for-/org/gov/parsing-model'],
        },
      ],
      [
        'dynamic references',
        {
          guardrailArn: '{{resolve:ssm:/org/gov/guard/guardrail/agent/arn}}',
          version: '{{resolve:ssm:/org/gov/guard/guardrail/agent/version}}',
        },
      ],
      [
        'unresolved tokens',
        {
          guardrailArn: Token.asString({ Ref: 'GuardrailArnParam' }),
          version: Token.asString({ Ref: 'GuardrailVersionParam' }),
        },
      ],
    ])('accepts %s', (_, guardrail) => {
      expect(() => validateEnforcedGuardrail(guardrail)).not.toThrow();
    });
  });
});
