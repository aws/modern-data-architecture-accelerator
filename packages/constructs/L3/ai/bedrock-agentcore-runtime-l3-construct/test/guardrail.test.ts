/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { GUARDRAIL_PROFILE_WILDCARD_REASON } from '@aws-mdaa/agentcore-shared';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Token } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import {
  BedrockAgentcoreRuntimeL3Construct,
  BedrockAgentcoreRuntimeL3ConstructProps,
  GUARDRAIL_IDENTIFIER_ENV_VAR,
  GUARDRAIL_VERSION_ENV_VAR,
  RuntimeGuardrailProperty,
} from '../lib';

// A 12-digit account and an aws partition, because guardrailArn and kmsKeyArn are format-checked at synth.
const GUARDRAIL_ARN = 'arn:aws:bedrock:test-region:123456789012:guardrail/abc123';
const KEY_ARN = 'arn:aws:kms:test-region:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab';

describe('BedrockAgentcoreRuntimeL3Construct guardrail', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  const baseProps = (
    overrides: Partial<BedrockAgentcoreRuntimeL3ConstructProps> = {},
  ): BedrockAgentcoreRuntimeL3ConstructProps => ({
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
    enableTransactionSearch: false,
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    ...overrides,
  });

  const synth = (
    guardrail?: RuntimeGuardrailProperty,
    overrides: Partial<BedrockAgentcoreRuntimeL3ConstructProps> = {},
  ) => {
    new BedrockAgentcoreRuntimeL3Construct(
      testApp.testStack,
      'guardrail-runtime-construct',
      baseProps({ guardrail, ...overrides }),
    );
    return Template.fromStack(testApp.testStack);
  };

  const runtimePolicyStatements = (template: Template): { [key: string]: unknown }[] => {
    const policies = template.findResources('AWS::IAM::ManagedPolicy', {
      Properties: { Description: Match.stringLikeRegexp('Managed policy for Bedrock AgentCore Runtime') },
    });
    const [policy] = Object.values(policies);
    return policy.Properties.PolicyDocument.Statement;
  };

  describe('container variables', () => {
    test('passes the guardrail ARN and version to the container', () => {
      const template = synth({ guardrailArn: GUARDRAIL_ARN, version: '3' });

      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        EnvironmentVariables: {
          [GUARDRAIL_IDENTIFIER_ENV_VAR]: GUARDRAIL_ARN,
          [GUARDRAIL_VERSION_ENV_VAR]: '3',
          UNIFIED_TRACES_DESTINATION_ENABLED: 'true',
        },
      });
    });

    test('keeps configured variables beside the guardrail variables', () => {
      const template = synth(
        { guardrailArn: GUARDRAIL_ARN, version: 'DRAFT' },
        { environmentVariables: { LOG_LEVEL: 'INFO' } },
      );

      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        EnvironmentVariables: Match.objectLike({ LOG_LEVEL: 'INFO', [GUARDRAIL_VERSION_ENV_VAR]: 'DRAFT' }),
      });
    });

    test('sets no guardrail variables when no guardrail is configured', () => {
      const template = synth();

      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        EnvironmentVariables: Match.objectEquals({ UNIFIED_TRACES_DESTINATION_ENABLED: 'true' }),
      });
    });
  });

  describe('execution role', () => {
    test('grants ApplyGuardrail on the guardrail and Decrypt on its key only through Bedrock', () => {
      const statements = runtimePolicyStatements(
        synth({ guardrailArn: GUARDRAIL_ARN, version: '3', kmsKeyArn: KEY_ARN }),
      );

      expect(statements).toEqual(
        expect.arrayContaining([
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
        ]),
      );
    });

    test('denies model calls that do not name the numbered version, by default', () => {
      const statements = runtimePolicyStatements(synth({ guardrailArn: GUARDRAIL_ARN, version: '3' }));

      expect(statements).toContainEqual({
        Sid: 'DenyModelCallsWithoutGuardrail',
        Effect: 'Deny',
        Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        Resource: '*',
        Condition: { StringNotEquals: { 'bedrock:GuardrailIdentifier': `${GUARDRAIL_ARN}:3` } },
      });
    });

    test('compares against the bare ARN for DRAFT', () => {
      const statements = runtimePolicyStatements(synth({ guardrailArn: GUARDRAIL_ARN, version: 'DRAFT' }));
      const deny = statements.find(statement => statement.Sid === 'DenyModelCallsWithoutGuardrail');

      expect(deny?.Condition).toEqual({ StringNotEquals: { 'bedrock:GuardrailIdentifier': GUARDRAIL_ARN } });
    });

    test('builds the Deny value from the same references the container receives', () => {
      // SSM references resolve to tokens: the version cannot be inspected, so it is joined as a number.
      const guardrailArn = Token.asString({ Ref: 'GuardrailArnParam' });
      const version = Token.asString({ Ref: 'GuardrailVersionParam' });
      const template = synth({ guardrailArn, version });
      const deny = runtimePolicyStatements(template).find(
        statement => statement.Sid === 'DenyModelCallsWithoutGuardrail',
      );

      expect(deny?.Condition).toEqual({
        StringNotEquals: {
          'bedrock:GuardrailIdentifier': {
            'Fn::Join': ['', [{ Ref: 'GuardrailArnParam' }, ':', { Ref: 'GuardrailVersionParam' }]],
          },
        },
      });
      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        EnvironmentVariables: Match.objectLike({
          [GUARDRAIL_IDENTIFIER_ENV_VAR]: { Ref: 'GuardrailArnParam' },
          [GUARDRAIL_VERSION_ENV_VAR]: { Ref: 'GuardrailVersionParam' },
        }),
      });
    });

    test('adds no Deny when enforce is false', () => {
      const statements = runtimePolicyStatements(synth({ guardrailArn: GUARDRAIL_ARN, version: '3', enforce: false }));

      expect(statements.map(statement => statement.Sid)).toContain('AllowApplyBedrockGuardrail');
      expect(statements.map(statement => statement.Sid)).not.toContain('DenyModelCallsWithoutGuardrail');
    });

    test('grants the guardrail profile in every Region for a Standard-tier guardrail', () => {
      const statements = runtimePolicyStatements(
        synth({ guardrailArn: GUARDRAIL_ARN, version: '3', crossRegionProfileId: 'us.guardrail.v1:0' }),
      );
      const apply = statements.find(statement => statement.Sid === 'AllowApplyBedrockGuardrail');

      expect(apply?.Resource).toEqual([
        GUARDRAIL_ARN,
        'arn:test-partition:bedrock:*:test-account:guardrail-profile/us.guardrail.v1:0',
      ]);
    });

    test('adds no guardrail statements when no guardrail is configured', () => {
      const sids = runtimePolicyStatements(synth()).map(statement => statement.Sid);

      expect(sids).not.toContain('AllowApplyBedrockGuardrail');
      expect(sids).not.toContain('GuardrailKmsDecrypt');
      expect(sids).not.toContain('DenyModelCallsWithoutGuardrail');
    });
  });

  describe('referenced execution role', () => {
    const roleArn = 'arn:aws:iam::123456789012:role/existing-runtime-role';

    test('passes the guardrail and warns that the role must be granted it when enforce is false', () => {
      const template = synth({ guardrailArn: GUARDRAIL_ARN, version: '3', enforce: false }, { roleArn });

      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        RoleArn: roleArn,
        EnvironmentVariables: Match.objectLike({ [GUARDRAIL_IDENTIFIER_ENV_VAR]: GUARDRAIL_ARN }),
      });
      Annotations.fromStack(testApp.testStack).hasWarning(
        '*',
        Match.stringLikeRegexp('guardrail grants are not attached to the referenced execution role'),
      );
    });
  });

  describe('pinned runtime endpoint', () => {
    test('warns that an endpoint pinned to an earlier runtime version is denied under enforcement', () => {
      synth(
        { guardrailArn: GUARDRAIL_ARN, version: '3' },
        { runtimeEndpoint: { name: 'pinned_endpoint', agentRuntimeVersion: '1' } },
      );

      const annotations = Annotations.fromStack(testApp.testStack);
      annotations.hasWarning(
        '*',
        Match.stringLikeRegexp('runtimeEndpoint pins runtime version 1, but the guardrail Deny applies'),
      );
    });

    test('does not warn when enforcement is off', () => {
      synth(
        { guardrailArn: GUARDRAIL_ARN, version: '3', enforce: false },
        { runtimeEndpoint: { name: 'pinned_endpoint', agentRuntimeVersion: '1' } },
      );

      const annotations = Annotations.fromStack(testApp.testStack);
      annotations.hasNoWarning('*', Match.stringLikeRegexp('runtimeEndpoint pins'));
    });
  });

  describe('values unknown at synth', () => {
    test('accepts the placeholder of an SSM lookup not yet in context', () => {
      expect(() =>
        synth({
          guardrailArn: 'dummy-value-for-/org/domain/builder/guardrail/g/arn',
          version: 'dummy-value-for-/org/domain/builder/guardrail/g/version',
          kmsKeyArn: 'dummy-value-for-/org/domain/builder/kms/arn',
        }),
      ).not.toThrow();
    });

    test('accepts dynamic references it cannot check at synth', () => {
      expect(() =>
        synth({
          guardrailArn: '{{resolve:ssm:/org/domain/builder/guardrail/g/arn}}',
          version: '{{resolve:ssm:/org/domain/builder/guardrail/g/version}}',
          kmsKeyArn: '{{resolve:ssm:/org/domain/builder/kms/arn}}',
        }),
      ).not.toThrow();
    });
  });

  describe('cdk-nag suppression', () => {
    const suppressionReasons = (template: Template): string =>
      JSON.stringify(
        Object.values(
          template.findResources('AWS::IAM::ManagedPolicy', {
            Properties: { Description: Match.stringLikeRegexp('Managed policy for Bedrock AgentCore Runtime') },
          }),
        ).map(policy => policy.Metadata),
      );

    test('justifies the guardrail-profile wildcard when the guardrail uses a profile', () => {
      const template = synth({ guardrailArn: GUARDRAIL_ARN, version: '3', crossRegionProfileId: 'us.guardrail.v1:0' });

      expect(suppressionReasons(template)).toContain(GUARDRAIL_PROFILE_WILDCARD_REASON);
    });

    test('adds no guardrail-profile justification without a profile', () => {
      const template = synth({ guardrailArn: GUARDRAIL_ARN, version: '3' });

      expect(suppressionReasons(template)).not.toContain(GUARDRAIL_PROFILE_WILDCARD_REASON);
    });
  });
});
