/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import {
  BedrockAgentcoreRuntimeL3Construct,
  BedrockAgentcoreRuntimeL3ConstructProps,
  GUARDRAIL_IDENTIFIER_ENV_VAR,
  GUARDRAIL_VERSION_ENV_VAR,
  RuntimeGuardrailProperty,
} from '../lib';

// A 12-digit account and an aws partition, because guardrailArn and kmsKeyArn are format-checked at synth.
const GUARDRAIL_ARN = 'arn:aws:bedrock:test-region:123456789012:guardrail/abc123';

const synthGuardrail = (
  guardrail: RuntimeGuardrailProperty,
  overrides: Partial<BedrockAgentcoreRuntimeL3ConstructProps> = {},
): BedrockAgentcoreRuntimeL3Construct => {
  const testApp = new MdaaTestApp();
  return new BedrockAgentcoreRuntimeL3Construct(testApp.testStack, 'guardrail-runtime-construct', {
    agentRuntimeName: 'guardrail-runtime',
    agentRuntimeArtifact: {
      containerConfiguration: {
        containerUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/my-runtime:latest',
      },
    },
    networkConfiguration: {
      securityGroups: ['sg-12345678'],
      subnets: ['subnet-12345678'],
    },
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    guardrail,
    ...overrides,
  });
};

describe('BedrockAgentcoreRuntimeL3Construct Exception Tests', () => {
  // '' is included because it survives the `??` default to the runtime's current version.
  test.each(['', '0', '1.0.0', 'latest', '100000'])(
    'runtimeEndpoint.agentRuntimeVersion "%s" is rejected at synth',
    agentRuntimeVersion => {
      const testApp = new MdaaTestApp();
      expect(
        () =>
          new BedrockAgentcoreRuntimeL3Construct(testApp.testStack, 'endpoint-runtime-construct', {
            agentRuntimeName: 'endpoint-runtime',
            agentRuntimeArtifact: {
              containerConfiguration: {
                containerUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/my-runtime:latest',
              },
            },
            networkConfiguration: {
              securityGroups: ['sg-12345678'],
              subnets: ['subnet-12345678'],
            },
            runtimeEndpoint: { name: 'my_endpoint', agentRuntimeVersion },
            naming: testApp.naming,
            roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
          }),
      ).toThrow(`Agentcore "runtimeEndpoint.agentRuntimeVersion" must match`);
    },
  );

  describe('guardrail', () => {
    test.each([
      [`${GUARDRAIL_ARN}:3`, 'versioned'],
      ['abc123', 'a bare id'],
      ['arn:aws:bedrock:test-region:123456789012:knowledge-base/abc123', 'another resource type'],
    ])('rejects guardrailArn %s (%s)', guardrailArn => {
      expect(() => synthGuardrail({ guardrailArn, version: '3' })).toThrow(
        'guardrail.guardrailArn must be an unversioned guardrail ARN',
      );
    });

    test.each(['0', 'draft', 'latest', '1.0', '123456789'])('rejects version %s', version => {
      expect(() => synthGuardrail({ guardrailArn: GUARDRAIL_ARN, version })).toThrow(
        'guardrail.version must be DRAFT or a version number',
      );
    });

    test.each([
      ['arn:aws:kms:test-region:123456789012:alias/guardrail-key', 'an alias ARN'],
      ['1234abcd-12ab-34cd-56ef-1234567890ab', 'a bare key id'],
    ])('rejects kmsKeyArn %s (%s)', kmsKeyArn => {
      expect(() => synthGuardrail({ guardrailArn: GUARDRAIL_ARN, version: '3', kmsKeyArn })).toThrow(
        'guardrail.kmsKeyArn must be a KMS key ARN',
      );
    });

    test.each([GUARDRAIL_IDENTIFIER_ENV_VAR, GUARDRAIL_VERSION_ENV_VAR])(
      'rejects environmentVariables that set %s',
      name => {
        expect(() =>
          synthGuardrail({ guardrailArn: GUARDRAIL_ARN, version: '3' }, { environmentVariables: { [name]: 'other' } }),
        ).toThrow(`environmentVariables sets ${name}, which guardrail sets`);
      },
    );

    test('rejects enforcement on a referenced execution role', () => {
      expect(() =>
        synthGuardrail(
          { guardrailArn: GUARDRAIL_ARN, version: '3' },
          { roleArn: 'arn:aws:iam::123456789012:role/existing-runtime-role' },
        ),
      ).toThrow('guardrail.enforce requires an execution role created by this module');
    });
  });
});
