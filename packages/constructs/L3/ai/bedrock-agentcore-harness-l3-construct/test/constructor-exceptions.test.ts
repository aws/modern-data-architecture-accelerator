/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Token } from 'aws-cdk-lib';
import { Key } from 'aws-cdk-lib/aws-kms';
import {
  BedrockAgentcoreHarnessL3Construct,
  BedrockAgentcoreHarnessL3ConstructProps,
  HarnessGuardrailAssociation,
} from '../lib';

const GUARDRAILS = { 'my-guardrail': { guardrailId: 'resolved-id', guardrailVersion: '3' } };

const synthGuardrail = (
  guardrail: HarnessGuardrailAssociation,
  overrides: Partial<BedrockAgentcoreHarnessL3ConstructProps> = {},
): BedrockAgentcoreHarnessL3Construct => {
  const testApp = new MdaaTestApp();
  return new BedrockAgentcoreHarnessL3Construct(testApp.testStack, 'guardrail-harness-construct', {
    harnessName: 'guardrail-harness',
    modelId: 'anthropic.claude-sonnet-4-6-20250514-v1:0',
    systemPrompt: 'Be concise.',
    networkConfiguration: { securityGroups: ['sg-test'], subnets: ['subnet-test'] },
    kmsKey: new Key(testApp.testStack, 'TestKmsKey', { enableKeyRotation: true }),
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    guardrails: GUARDRAILS,
    guardrail,
    ...overrides,
  });
};

describe('BedrockAgentcoreHarnessL3Construct Exception Tests', () => {
  describe('guardrail.id', () => {
    // A malformed literal id renders a Deny that matches no model call under enforce.
    test.each([
      ['a versioned guardrail ARN', 'arn:aws:bedrock:test-region:123456789012:guardrail/abc123:1'],
      ['an uppercase id', 'ABC123'],
      ['a guardrail name', 'my-guardrail'],
      ['a guardrail profile ARN', 'arn:aws:bedrock:test-region:123456789012:guardrail-profile/us.guardrail.v1:0'],
    ])('rejects %s', (_description, id) => {
      expect(() => synthGuardrail({ id, version: '1', enforce: true })).toThrow(
        `Harness guardrail "id" must be a config:<name> reference, a guardrail id or an unversioned guardrail ARN; received "${id}".`,
      );
    });

    test.each([
      ['a guardrail id', 'abc123'],
      ['an unversioned guardrail ARN', 'arn:aws:bedrock:test-region:123456789012:guardrail/abc123'],
      ['an unresolved token', Token.asString({ Ref: 'GuardrailId' })],
      ['a CloudFormation dynamic reference', '{{resolve:ssm:/org/domain/guardrail/id}}'],
      ['an SSM lookup placeholder', 'dummy-value-for-/org/domain/guardrail/id'],
    ])('accepts %s', (_description, id) => {
      expect(() => synthGuardrail({ id, version: '1', enforce: true })).not.toThrow();
    });
  });

  describe('guardrail.enforce', () => {
    const role = { arn: 'arn:test-partition:iam::test-account:role/shared-role' };

    // Enforcement is on by default, and on a shared role its Deny would refuse other users' model calls.
    test('rejects a referenced role with enforce unset', () => {
      expect(() => synthGuardrail({ id: 'abc123', version: '1' }, { role })).toThrow(
        'Harness "guardrail-harness" references a role, so guardrail "enforce" must be set',
      );
    });

    test.each([true, false])('accepts a referenced role with enforce set to %s', enforce => {
      expect(() => synthGuardrail({ id: 'abc123', version: '1', enforce }, { role })).not.toThrow();
    });
  });

  describe('guardrail.version', () => {
    // Converse accepts only DRAFT or a number, so a bad literal is rejected with or without enforce.
    test.each([
      ['draft', 'abc123', false],
      ['0', 'abc123', false],
      ['1.0', 'abc123', true],
      ['latest', 'config:my-guardrail', false],
      ['Draft', 'config:my-guardrail', true],
      ['123456789', 'abc123', true],
    ])('rejects version "%s" (id %s, enforce %s)', (version, id, enforce) => {
      expect(() => synthGuardrail({ id, version, enforce })).toThrow(
        `Harness guardrail "version" must be DRAFT or a version number 1-99999999; received "${version}".`,
      );
    });

    test.each([
      ['DRAFT', 'DRAFT'],
      ['a version number', '99999999'],
      ['an unresolved token', Token.asString({ Ref: 'GuardrailVersion' })],
      ['a CloudFormation dynamic reference', '{{resolve:ssm:/org/domain/guardrail/version}}'],
      ['an SSM lookup placeholder', 'dummy-value-for-/org/domain/guardrail/version'],
    ])('accepts %s', (_description, version) => {
      expect(() => synthGuardrail({ id: 'abc123', version, enforce: true })).not.toThrow();
      expect(() => synthGuardrail({ id: 'config:my-guardrail', version })).not.toThrow();
    });
  });
});
