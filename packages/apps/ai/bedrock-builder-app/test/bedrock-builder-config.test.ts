/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { BedrockBuilderConfigParser } from '../lib/bedrock-builder-config';

const TOPIC_ARN = 'arn:test-partition:sns:test-region:test-account:security-alarms';

function parse(guardrailAlarms: object): BedrockBuilderConfigParser {
  const app = new MdaaTestApp();
  return new BedrockBuilderConfigParser(app.testStack, {
    org: 'test-org',
    domain: 'test-domain',
    environment: 'test-env',
    module_name: 'test-module',
    naming: app.naming,
    rawConfig: { dataAdminRoles: [{ name: 'Admin' }], guardrailAlarms },
  });
}

// The notification target is a union of two shapes in the schema, so an invalid target
// fails schema validation (and the editor's schema check) rather than only at synth.
describe('guardrailAlarms notification target schema', () => {
  test.each([
    ['an existing topic', { notificationTopicArn: TOPIC_ARN }],
    ['a created topic with emails', { createNotificationTopic: true, notificationEmails: ['ops@example.com'] }],
  ])('accepts %s', (_, guardrailAlarms) => {
    expect(parse(guardrailAlarms).guardrailAlarms).toEqual(guardrailAlarms);
  });

  test.each([
    ['both targets', { notificationTopicArn: TOPIC_ARN, createNotificationTopic: true }],
    ['no target', { periodSeconds: 300 }],
    ['emails with an existing topic', { notificationTopicArn: TOPIC_ARN, notificationEmails: ['ops@example.com'] }],
  ])('rejects %s', (_, guardrailAlarms) => {
    expect(() => parse(guardrailAlarms)).toThrow(/shape errors/);
  });
});

// The evaluation alarms' notification target is the same two-shape union, so it is rejected the same way.
describe('evaluationAlarms notification target schema', () => {
  const parseEvaluationAlarms = (evaluationAlarms: object): BedrockBuilderConfigParser => {
    const app = new MdaaTestApp();
    return new BedrockBuilderConfigParser(app.testStack, {
      org: 'test-org',
      domain: 'test-domain',
      environment: 'test-env',
      module_name: 'test-module',
      naming: app.naming,
      rawConfig: { dataAdminRoles: [{ name: 'Admin' }], evaluationAlarms },
    });
  };

  test.each([
    ['an existing topic', { notificationTopicArn: TOPIC_ARN }],
    ['a created topic with emails', { createNotificationTopic: true, notificationEmails: ['ops@example.com'] }],
  ])('accepts %s', (_, evaluationAlarms) => {
    expect(parseEvaluationAlarms(evaluationAlarms).evaluationAlarms).toEqual(evaluationAlarms);
  });

  test.each([
    ['both targets', { notificationTopicArn: TOPIC_ARN, createNotificationTopic: true }],
    ['no target', { periodSeconds: 300 }],
    ['emails with an existing topic', { notificationTopicArn: TOPIC_ARN, notificationEmails: ['ops@example.com'] }],
  ])('rejects %s', (_, evaluationAlarms) => {
    expect(() => parseEvaluationAlarms(evaluationAlarms)).toThrow(/shape errors/);
  });
});

describe('harness guardrail enforce schema', () => {
  const parseHarnessGuardrail = (guardrail: object): BedrockBuilderConfigParser => {
    const app = new MdaaTestApp();
    return new BedrockBuilderConfigParser(app.testStack, {
      org: 'test-org',
      domain: 'test-domain',
      environment: 'test-env',
      module_name: 'test-module',
      naming: app.naming,
      rawConfig: {
        dataAdminRoles: [{ name: 'Admin' }],
        harnesses: {
          agent: {
            modelId: 'anthropic.claude-sonnet-4-6-20250514-v1:0',
            systemPrompt: 'Be helpful.',
            networkConfiguration: { securityGroups: ['sg-test'], subnets: ['subnet-test'] },
            guardrail,
          },
        },
      },
    });
  };

  test('accepts enforce on a config:<name> guardrail reference', () => {
    const guardrail = { id: 'config:agent', enforce: true };
    expect(parseHarnessGuardrail(guardrail).harnesses?.agent.guardrail).toEqual(guardrail);
  });

  // A string 'true' or 'false' is coerced, as for values from context, so only other strings are rejected.
  test.each([
    ['an enforce that is not a boolean', { id: 'config:agent', enforce: 'always' }],
    ['a misspelt enforce', { id: 'config:agent', enforced: true }],
  ])('rejects %s', (_, guardrail) => {
    expect(() => parseHarnessGuardrail(guardrail)).toThrow(/shape errors/);
  });
});

describe('gateway policyEngine schema', () => {
  const parseGateway = (policyEngine: object): BedrockBuilderConfigParser => {
    const app = new MdaaTestApp();
    return new BedrockBuilderConfigParser(app.testStack, {
      org: 'test-org',
      domain: 'test-domain',
      environment: 'test-env',
      module_name: 'test-module',
      naming: app.naming,
      rawConfig: { dataAdminRoles: [{ name: 'Admin' }], gateways: { gw: { policyEngine } } },
    });
  };

  const policies = {
    'allow-read': {
      cedarFile: './policies/allow-read.cedar',
      enforcementMode: 'ACTIVE',
      validationMode: 'FAIL_ON_ANY_FINDINGS',
    },
  };

  test.each([
    ['inline policies', { mode: 'ENFORCE', policies }],
    [
      'an attached engine',
      {
        mode: 'LOG_ONLY',
        policyEngineArn: 'arn:test-partition:bedrock-agentcore:test-region:111111111111:policy-engine/e-1',
        kmsKeyArn: 'arn:test-partition:kms:test-region:111111111111:key/a1b2c3d4-56ef-78ab-90cd-1234567890ef',
      },
    ],
  ])('accepts %s', (_, policyEngine) => {
    expect(parseGateway(policyEngine).gateways?.gw.policyEngine).toEqual(policyEngine);
  });

  // A misspelt or wrongly-typed policy field fails the schema, and so does a policyEngine that is not
  // exactly one of the attached form (policyEngineArn + kmsKeyArn) or the inline form (policies). The
  // gateway construct repeats these checks at synth with its own messages.
  test.each([
    ['a misspelt policies field', { mode: 'ENFORCE', policy: policies }],
    ['a policy with no cedarFile', { mode: 'ENFORCE', policies: { p: { enforcementMode: 'ACTIVE' } } }],
    [
      'a policy with an invalid enforcementMode',
      { mode: 'ENFORCE', policies: { p: { ...policies['allow-read'], enforcementMode: 'MAYBE' } } },
    ],
    [
      'both policyEngineArn and policies',
      {
        mode: 'ENFORCE',
        policyEngineArn: 'arn:test-partition:bedrock-agentcore:test-region:111111111111:policy-engine/e-1',
        kmsKeyArn: 'arn:test-partition:kms:test-region:111111111111:key/a1b2c3d4-56ef-78ab-90cd-1234567890ef',
        policies,
      },
    ],
    ['neither policyEngineArn nor policies', { mode: 'ENFORCE' }],
    [
      'policyEngineArn without kmsKeyArn',
      {
        mode: 'LOG_ONLY',
        policyEngineArn: 'arn:test-partition:bedrock-agentcore:test-region:111111111111:policy-engine/e-1',
      },
    ],
    [
      'kmsKeyArn with policies',
      {
        mode: 'ENFORCE',
        kmsKeyArn: 'arn:test-partition:kms:test-region:111111111111:key/a1b2c3d4-56ef-78ab-90cd-1234567890ef',
        policies,
      },
    ],
  ])('rejects %s', (_, policyEngine) => {
    expect(() => parseGateway(policyEngine)).toThrow(/shape errors/);
  });
});
