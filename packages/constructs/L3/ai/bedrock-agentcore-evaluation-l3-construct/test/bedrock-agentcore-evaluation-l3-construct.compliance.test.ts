/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Key } from 'aws-cdk-lib/aws-kms';
import { BedrockAgentcoreEvaluationL3Construct } from '../lib';

const LAMBDA_ARN = 'arn:test-partition:lambda:test-region:test-account:function:pii-check';
const TOPIC_ARN = 'arn:test-partition:sns:test-region:test-account:security-alarms';
const RUNTIME_ID = 'my_agent-AbCdEf1234';
const AGENT_LOG_GROUP_ARN = `arn:test-partition:logs:test-region:test-account:log-group:/aws/bedrock-agentcore/runtimes/${RUNTIME_ID}-DEFAULT`;

describe('BedrockAgentcoreEvaluationL3Construct Compliance Tests', () => {
  describe('a judge, a code-based evaluator and an alarmed online evaluation of a runtime', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    const kmsKey = new Key(stack, 'EvaluationKey', { enableKeyRotation: true });
    new BedrockAgentcoreEvaluationL3Construct(stack, 'compliant-evaluations', {
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      kmsKey,
      evaluators: {
        tool_boundary: {
          level: 'TRACE',
          llmAsAJudge: {
            modelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
            instructions: 'Did the agent use a tool outside its approved task? {context} {assistant_turn}',
            ratingScale: {
              numerical: [{ value: 1, label: 'Within boundary', definition: 'Every call served the task.' }],
            },
          },
        },
        pii: { level: 'TRACE', codeBased: { lambda: LAMBDA_ARN } },
      },
      onlineEvaluations: {
        support: {
          agent: { runtime: { id: RUNTIME_ID } },
          samplingPercentage: 10,
          evaluators: ['Builtin.Harmfulness', 'config:tool_boundary', 'config:pii'],
          scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } },
        },
      },
      alarmSettings: { alarmTopicArn: TOPIC_ARN, periodSeconds: 300, evaluationPeriods: 7, datapointsToAlarm: 1 },
    });
    testApp.checkCdkNagCompliance(stack);
    const template = Template.fromStack(stack);

    test('the LLM judge is encrypted with the customer-managed key', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::Evaluator', {
        EvaluatorConfig: { LlmAsAJudge: Match.anyValue() },
        KmsKeyArn: stack.resolve(kmsKey.keyArn),
      });
    });

    test('results are written back to the agent log group, which carries its own CMK and masking', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::OnlineEvaluationConfig', {
        OutputConfig: { CloudWatchConfig: { ResultDestination: 'SOURCE_LOG_GROUP' } },
      });
      template.resourceCountIs('AWS::Logs::LogGroup', 0);
    });

    test('the execution role trusts AgentCore only from this account, with the documented source ARNs', () => {
      template.hasResourceProperties('AWS::IAM::Role', {
        AssumeRolePolicyDocument: {
          Statement: [
            Match.objectLike({
              Principal: { Service: 'bedrock-agentcore.amazonaws.com' },
              Condition: {
                StringEquals: { 'aws:SourceAccount': 'test-account', 'aws:ResourceAccount': 'test-account' },
                ArnLike: {
                  'aws:SourceArn': [
                    'arn:test-partition:bedrock-agentcore:test-region:test-account:evaluator/*',
                    'arn:test-partition:bedrock-agentcore:test-region:test-account:online-evaluation-config/*',
                  ],
                },
              },
            }),
          ],
        },
      });
    });

    test('the execution role reads only the evaluated agent log group and has no unscoped grant', () => {
      const policy = Object.values(template.findResources('AWS::IAM::ManagedPolicy'))[0];
      const statements = policy.Properties.PolicyDocument.Statement as { Sid: string; Resource: unknown }[];
      expect(statements.find(entry => entry.Sid === 'AgentTraceRead')?.Resource).toEqual([
        AGENT_LOG_GROUP_ARN,
        `${AGENT_LOG_GROUP_ARN}:*`,
      ]);
      expect(JSON.stringify(statements)).not.toContain('"Resource":"*"');
      expect(statements.find(entry => entry.Sid === 'CodeEvaluatorInvocation')?.Resource).toEqual([
        LAMBDA_ARN,
        `${LAMBDA_ARN}:*`,
      ]);
    });

    test('the construct does not change the key policy', () => {
      expect(JSON.stringify(template.findResources('AWS::KMS::Key'))).not.toContain('bedrock-agentcore.amazonaws.com');
    });

    test('every alarm notifies the given topic', () => {
      template.resourceCountIs('AWS::CloudWatch::Alarm', 2);
      template.allResourcesProperties('AWS::CloudWatch::Alarm', { AlarmActions: [TOPIC_ARN] });
    });
  });

  describe('an online evaluation of a harness with only the default no-scores alarm', () => {
    const HARNESS_RUNTIME_ID = 'support_rt-AbCdEf1234';
    const HARNESS_LOG_GROUP_ARN = `arn:test-partition:logs:test-region:test-account:log-group:/aws/bedrock-agentcore/runtimes/${HARNESS_RUNTIME_ID}-DEFAULT`;
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    const kmsKey = new Key(stack, 'EvaluationKey', { enableKeyRotation: true });
    new BedrockAgentcoreEvaluationL3Construct(stack, 'compliant-harness-evaluations', {
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      kmsKey,
      harnesses: {
        support: { runtimeId: HARNESS_RUNTIME_ID, runtimeName: 'support_rt', hasNamedEndpoint: false },
      },
      onlineEvaluations: {
        support: {
          agent: { harness: 'config:support' },
          samplingPercentage: 10,
          evaluators: ['Builtin.Harmfulness'],
        },
      },
      alarmSettings: { alarmTopicArn: TOPIC_ARN, periodSeconds: 300, evaluationPeriods: 7, datapointsToAlarm: 1 },
    });
    testApp.checkCdkNagCompliance(stack);
    const template = Template.fromStack(stack);

    test('the execution role reads only the harness runtime log group and has no unscoped grant', () => {
      const policy = Object.values(template.findResources('AWS::IAM::ManagedPolicy'))[0];
      const statements = policy.Properties.PolicyDocument.Statement as { Sid: string; Resource: unknown }[];
      expect(statements.find(entry => entry.Sid === 'AgentTraceRead')?.Resource).toEqual([
        HARNESS_LOG_GROUP_ARN,
        `${HARNESS_LOG_GROUP_ARN}:*`,
      ]);
      expect(JSON.stringify(statements)).not.toContain('"Resource":"*"');
    });

    test('the only alarm is the no-scores alarm, and it notifies the given topic', () => {
      template.resourceCountIs('AWS::CloudWatch::Alarm', 1);
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmActions: [TOPIC_ARN],
        Metrics: Match.anyValue(),
      });
    });
  });
});
