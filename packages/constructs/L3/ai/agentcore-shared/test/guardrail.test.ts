/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Token } from 'aws-cdk-lib';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import {
  buildGuardrailEnforcementStatement,
  buildGuardrailUseStatements,
  GUARDRAIL_ENFORCED_ACTIONS,
  GUARDRAIL_ENFORCEMENT_SID,
  GUARDRAIL_PROFILE_WILDCARD_REASON,
  guardrailIdentifierConditionValue,
} from '../lib';

const GUARDRAIL_ARN = 'arn:test-partition:bedrock:test-region:test-account:guardrail/abc123';
const KEY_ARN = 'arn:test-partition:kms:test-region:test-account:key/1234abcd-12ab-34cd-56ef-1234567890ab';

describe('guardrailIdentifierConditionValue', () => {
  test('is the bare guardrail ARN for DRAFT', () => {
    expect(guardrailIdentifierConditionValue({ guardrailArn: GUARDRAIL_ARN, guardrailVersion: 'DRAFT' })).toBe(
      GUARDRAIL_ARN,
    );
  });

  test('appends a numbered version to the ARN', () => {
    expect(guardrailIdentifierConditionValue({ guardrailArn: GUARDRAIL_ARN, guardrailVersion: '3' })).toBe(
      `${GUARDRAIL_ARN}:3`,
    );
  });
});

describe('buildGuardrailUseStatements', () => {
  let testApp: MdaaTestApp;
  const render = (statements: PolicyStatement[]) =>
    statements.map(statement => testApp.testStack.resolve(statement.toStatementJson()));

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  test('grants ApplyGuardrail on the guardrail and Decrypt on its key only through Bedrock', () => {
    const statements = render(
      buildGuardrailUseStatements(testApp.testStack, { guardrailArn: GUARDRAIL_ARN, kmsKeyArn: KEY_ARN }),
    );

    expect(statements).toEqual([
      {
        Sid: 'AllowApplyBedrockGuardrail',
        Effect: 'Allow',
        Action: 'bedrock:ApplyGuardrail',
        Resource: GUARDRAIL_ARN,
      },
      {
        Sid: 'GuardrailKmsDecrypt',
        Effect: 'Allow',
        Action: ['kms:Decrypt', 'kms:DescribeKey'],
        Resource: KEY_ARN,
        Condition: { StringLike: { 'kms:ViaService': 'bedrock.test-region.amazonaws.com' } },
      },
    ]);
  });

  test('builds no KMS statement without a key', () => {
    const statements = render(buildGuardrailUseStatements(testApp.testStack, { guardrailArn: GUARDRAIL_ARN }));

    expect(statements).toHaveLength(1);
    expect(statements[0].Sid).toBe('AllowApplyBedrockGuardrail');
  });

  test('grants ApplyGuardrail on the guardrail profile in every Region for a cross-Region guardrail', () => {
    const [applyStatement] = render(
      buildGuardrailUseStatements(testApp.testStack, {
        guardrailArn: GUARDRAIL_ARN,
        crossRegionProfileId: 'us.guardrail.v1:0',
      }),
    );

    expect(applyStatement.Resource).toEqual([
      GUARDRAIL_ARN,
      'arn:test-partition:bedrock:*:test-account:guardrail-profile/us.guardrail.v1:0',
    ]);
  });
});

describe('buildGuardrailUseStatements validation', () => {
  test.each([
    '*',
    'us.guardrail.*',
    'arn:test-partition:bedrock:test-region:test-account:guardrail-profile/us.guardrail.v1:0',
  ])('rejects crossRegionProfileId %s', crossRegionProfileId => {
    const testApp = new MdaaTestApp();
    expect(() =>
      buildGuardrailUseStatements(testApp.testStack, { guardrailArn: GUARDRAIL_ARN, crossRegionProfileId }),
    ).toThrow('crossRegionProfileId must be a guardrail profile id such as us.guardrail.v1:0');
  });

  test('grants a profile id that is an unresolved token without checking its format', () => {
    const testApp = new MdaaTestApp();
    const crossRegionProfileId = Token.asString({ Ref: 'GuardrailProfileId' });
    const [applyStatement] = buildGuardrailUseStatements(testApp.testStack, {
      guardrailArn: GUARDRAIL_ARN,
      crossRegionProfileId,
    });

    expect(testApp.testStack.resolve(applyStatement.toStatementJson()).Resource).toEqual([
      GUARDRAIL_ARN,
      {
        'Fn::Join': [
          '',
          ['arn:test-partition:bedrock:*:test-account:guardrail-profile/', { Ref: 'GuardrailProfileId' }],
        ],
      },
    ]);
  });
});

describe('GUARDRAIL_PROFILE_WILDCARD_REASON', () => {
  test('justifies the wildcard of the guardrail grant it suppresses', () => {
    expect(GUARDRAIL_PROFILE_WILDCARD_REASON).toContain('AllowApplyBedrockGuardrail');
    expect(GUARDRAIL_PROFILE_WILDCARD_REASON).toContain('guardrail-profile');
  });
});

describe('buildGuardrailEnforcementStatement', () => {
  test('denies both model invocation actions on every resource unless the request names the version', () => {
    const statement = buildGuardrailEnforcementStatement({ guardrailArn: GUARDRAIL_ARN, guardrailVersion: '2' });

    expect(statement.toStatementJson()).toEqual({
      Sid: GUARDRAIL_ENFORCEMENT_SID,
      Effect: 'Deny',
      Action: GUARDRAIL_ENFORCED_ACTIONS,
      Resource: '*',
      Condition: { StringNotEquals: { 'bedrock:GuardrailIdentifier': `${GUARDRAIL_ARN}:2` } },
    });
  });

  test('compares against the bare ARN for DRAFT', () => {
    const statement = buildGuardrailEnforcementStatement({ guardrailArn: GUARDRAIL_ARN, guardrailVersion: 'DRAFT' });

    expect(statement.toStatementJson().Condition).toEqual({
      StringNotEquals: { 'bedrock:GuardrailIdentifier': GUARDRAIL_ARN },
    });
  });

  test('covers exactly the actions that carry bedrock:GuardrailIdentifier', () => {
    expect(GUARDRAIL_ENFORCED_ACTIONS).toEqual(['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream']);
  });
});
