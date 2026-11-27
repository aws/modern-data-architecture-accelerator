/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { BedrockSettingsL3Construct, EnforcedGuardrailProps } from '../lib';

// A 12-digit account and an aws partition, because guardrailArn is format-checked at synth.
const GUARDRAIL_ARN = 'arn:aws:bedrock:test-region:123456789012:guardrail/abc123';

const synthEnforcedGuardrail = (enforcedGuardrail: EnforcedGuardrailProps): BedrockSettingsL3Construct => {
  const testApp = new MdaaTestApp();
  return new BedrockSettingsL3Construct(testApp.testStack, 'bedrock-settings', {
    enableAuditLoggingToS3: false,
    enableAuditLoggingToCloudwatch: true,
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    enforcedGuardrail,
  });
};

describe('BedrockSettingsL3Construct Exception Tests', () => {
  describe('enforcedGuardrail', () => {
    test.each([
      [`${GUARDRAIL_ARN}:3`, 'versioned'],
      ['abc123', 'a bare id'],
      ['arn:aws:bedrock:test-region:123456789012:knowledge-base/abc123', 'another resource type'],
    ])('rejects guardrailArn %s (%s)', guardrailArn => {
      expect(() => synthEnforcedGuardrail({ guardrailArn, version: '3' })).toThrow(
        'enforcedGuardrail.guardrailArn must be an unversioned guardrail ARN',
      );
    });

    test.each(['DRAFT', 'draft'])('rejects version %s, which account-level enforcement does not accept', version => {
      expect(() => synthEnforcedGuardrail({ guardrailArn: GUARDRAIL_ARN, version })).toThrow(
        'enforcedGuardrail.version must be a numbered guardrail version: account-level enforcement does not accept DRAFT',
      );
    });

    test.each(['0', 'latest', '1.0', '123456789', ''])('rejects version %s', version => {
      expect(() => synthEnforcedGuardrail({ guardrailArn: GUARDRAIL_ARN, version })).toThrow(
        'enforcedGuardrail.version must be a version number 1-99999999',
      );
    });

    test.each([
      ['us.anthropic.claude-3-haiku-20240307-v1:0', 'an inference profile id'],
      ['arn:aws:bedrock:test-region::foundation-model/amazon.titan-embed-text-v2:0', 'a model ARN'],
      ['ALL', 'the ALL keyword'],
    ])('rejects excluded model %s (%s)', model => {
      expect(() =>
        synthEnforcedGuardrail({ guardrailArn: GUARDRAIL_ARN, version: '3', excludedModels: [model] }),
      ).toThrow(`enforcedGuardrail.excludedModels entries must be foundation model IDs`);
    });

    test('rejects an excluded model listed twice', () => {
      expect(() =>
        synthEnforcedGuardrail({
          guardrailArn: GUARDRAIL_ARN,
          version: '3',
          excludedModels: ['amazon.titan-embed-text-v2:0', 'amazon.titan-embed-text-v2:0'],
        }),
      ).toThrow('enforcedGuardrail.excludedModels lists a model more than once.');
    });
  });
});
