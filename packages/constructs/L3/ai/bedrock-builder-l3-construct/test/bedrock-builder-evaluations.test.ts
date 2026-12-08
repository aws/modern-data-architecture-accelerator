/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper, MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import {
  BedrockBuilderL3Construct,
  BedrockBuilderL3ConstructProps,
  EvaluationAlarmsProps,
  EvaluatorLlmAsAJudgeProps,
  EvaluatorProps,
  GuardrailAlarmsProps,
  LambdaFunctionProps,
  NamedEvaluatorProps,
  NamedGuardrailProps,
  NamedHarnessProps,
  NamedOnlineEvaluationProps,
  OnlineEvaluationProps,
} from '../lib';

// Exercises how the builder wires its evaluation config into the evaluation L3 construct: harness
// runtimes, generated-function references, the module key grants, the evaluationAlarms block and its
// topic, and the guards on them. The evaluation resources themselves are tested in
// bedrock-agentcore-evaluation-l3-construct.

const dataAdminRoleRef: MdaaRoleRef = {
  arn: 'arn:test-partition:iam::test-account:role/test-role',
  name: 'test-role',
};

const NET = { securityGroups: ['sg-test'], subnets: ['subnet-test'] };
const HARNESSES: NamedHarnessProps = {
  support: {
    modelId: 'anthropic.claude-sonnet-4-6-20250514-v1:0',
    systemPrompt: 'Be helpful.',
    networkConfiguration: NET,
  },
};
const LAMBDA_FUNCTIONS: LambdaFunctionProps = {
  functions: [
    {
      functionName: 'pii-check',
      srcDir: './test/lambda/test',
      handler: 'test_handler',
      roleArn: 'arn:test-partition:iam::test-account:role/test-lambda-role',
      runtime: 'python3.14',
    },
  ],
};
const EXISTING_TOPIC_ARN = 'arn:test-partition:sns:test-region:test-account:security-alarms';
const IMPORTED_KEY_ARN = 'arn:test-partition:kms:test-region:test-account:key/1234abcd-12ab-34cd-56ef-1234567890ab';

const JUDGE_LLM: EvaluatorLlmAsAJudgeProps = {
  modelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
  instructions: 'Did the agent use a tool outside its approved task? {context} {assistant_turn}',
  ratingScale: {
    numerical: [
      { value: 0, label: 'Violation', definition: 'A tool was used outside the task.' },
      { value: 1, label: 'Within boundary', definition: 'Every tool call served the task.' },
    ],
  },
};
const JUDGE: EvaluatorProps = {
  level: 'TRACE',
  description: 'Flags tool use outside the approved task',
  llmAsAJudge: JUDGE_LLM,
};
const CODE_CHECK: EvaluatorProps = { level: 'TRACE', codeBased: { lambda: 'generated-function:pii-check' } };

// The no-scores alarm is on by default and needs evaluationAlarms, so the shared fixture opts out; the
// no-scores tests turn it back on.
const HARNESS_EVALUATION: OnlineEvaluationProps = {
  agent: { harness: 'config:support' },
  samplingPercentage: 10,
  evaluators: ['Builtin.Harmfulness', 'Builtin.Stereotyping', 'Builtin.ToolSelectionAccuracy'],
  noScoresAlarm: { enabled: false },
};
const NO_SCORES_ON: OnlineEvaluationProps = { ...HARNESS_EVALUATION, noScoresAlarm: undefined };

interface SynthProps {
  readonly guardrails?: NamedGuardrailProps;
  readonly guardrailAlarms?: GuardrailAlarmsProps;
  readonly evaluators?: NamedEvaluatorProps;
  readonly onlineEvaluations?: NamedOnlineEvaluationProps;
  readonly evaluationAlarms?: EvaluationAlarmsProps;
  readonly kmsKeyArn?: string;
}

function synth(props: SynthProps): MdaaTestApp {
  const testApp = new MdaaTestApp();
  const constructProps: BedrockBuilderL3ConstructProps = {
    dataAdminRoles: [dataAdminRoleRef],
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    naming: testApp.naming,
    harnesses: HARNESSES,
    lambdaFunctions: LAMBDA_FUNCTIONS,
    ...props,
  };
  new BedrockBuilderL3Construct(testApp.testStack, 'test-construct', constructProps);
  return testApp;
}

function template(props: SynthProps): Template {
  return Template.fromStack(synth(props).testStack);
}

function onlyResource(t: Template, type: string): { Properties: Record<string, unknown> } {
  const resources = Object.values(t.findResources(type));
  expect(resources).toHaveLength(1);
  return resources[0] as { Properties: Record<string, unknown> };
}

function evaluationPolicyStatements(t: Template): Record<string, unknown>[] {
  const policies = Object.values(t.findResources('AWS::IAM::ManagedPolicy')).filter(policy =>
    JSON.stringify(policy.Properties.PolicyDocument).includes('AgentTraceRead'),
  );
  expect(policies).toHaveLength(1);
  return policies[0].Properties.PolicyDocument.Statement as Record<string, unknown>[];
}

function statement(statements: Record<string, unknown>[], sid: string): Record<string, unknown> | undefined {
  return statements.find(candidate => candidate.Sid === sid);
}

describe('BedrockBuilderL3Construct evaluations', () => {
  test('creates no evaluation resources when none are configured', () => {
    const t = template({});
    t.resourceCountIs('AWS::BedrockAgentCore::Evaluator', 0);
    t.resourceCountIs('AWS::BedrockAgentCore::OnlineEvaluationConfig', 0);
  });

  test('evaluates a harness through its runtime log group and writes results back to it', () => {
    const t = template({ onlineEvaluations: { support: HARNESS_EVALUATION } });
    const harnessId = Object.keys(t.findResources('AWS::BedrockAgentCore::Harness'))[0];
    t.hasResourceProperties('AWS::BedrockAgentCore::OnlineEvaluationConfig', {
      DataSourceConfig: {
        CloudWatchLogs: {
          LogGroupNames: [
            {
              'Fn::Join': [
                '',
                [
                  '/aws/bedrock-agentcore/runtimes/',
                  { 'Fn::GetAtt': [harnessId, 'Environment.AgentCoreRuntimeEnvironment.AgentRuntimeId'] },
                  '-DEFAULT',
                ],
              ],
            },
          ],
          ServiceNames: [
            {
              'Fn::Join': [
                '',
                [{ 'Fn::GetAtt': [harnessId, 'Environment.AgentCoreRuntimeEnvironment.AgentRuntimeName'] }, '.DEFAULT'],
              ],
            },
          ],
        },
      },
      Evaluators: [
        { EvaluatorId: 'Builtin.Harmfulness' },
        { EvaluatorId: 'Builtin.Stereotyping' },
        { EvaluatorId: 'Builtin.ToolSelectionAccuracy' },
      ],
      Rule: { SamplingConfig: { SamplingPercentage: 10 } },
      OutputConfig: { CloudWatchConfig: { ResultDestination: 'SOURCE_LOG_GROUP' } },
      ExecutionStatus: 'ENABLED',
    });
  });

  test('encrypts a judge with the module key, lets AgentCore decrypt it, and grants only its model', () => {
    const t = template({
      evaluators: { tool_boundary: JUDGE },
      onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:tool_boundary'] } },
    });
    const keyId = Object.keys(t.findResources('AWS::KMS::Key'))[0];
    t.hasResourceProperties('AWS::BedrockAgentCore::Evaluator', {
      Level: 'TRACE',
      KmsKeyArn: { 'Fn::GetAtt': [keyId, 'Arn'] },
      EvaluatorConfig: {
        LlmAsAJudge: {
          ModelConfig: { BedrockEvaluatorModelConfig: { ModelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0' } },
        },
      },
    });
    t.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AllowAgentCoreEvaluationsDecrypt',
            Action: 'kms:Decrypt',
            Principal: { Service: 'bedrock-agentcore.amazonaws.com' },
            Condition: {
              StringEquals: { 'aws:SourceAccount': 'test-account' },
              ArnLike: { 'aws:SourceArn': 'arn:test-partition:bedrock-agentcore:test-region:test-account:evaluator/*' },
            },
          }),
        ]),
      },
    });
    const profileArn =
      'arn:test-partition:bedrock:test-region:test-account:inference-profile/us.anthropic.claude-sonnet-4-20250514-v1:0';
    const statements = evaluationPolicyStatements(t);
    expect(statement(statements, 'BedrockJudgeModelInvocation')).toMatchObject({ Resource: profileArn });
    expect(statement(statements, 'BedrockJudgeProfileModelInvocation0')).toMatchObject({
      Resource: 'arn:test-partition:bedrock:*::foundation-model/anthropic.claude-sonnet-4-20250514-v1:0',
      Condition: { StringLike: { 'bedrock:InferenceProfileArn': profileArn } },
    });
    t.hasResourceProperties('AWS::BedrockAgentCore::OnlineEvaluationConfig', {
      Evaluators: [{ EvaluatorId: { 'Fn::GetAtt': [Match.anyValue(), 'EvaluatorId'] } }],
    });
  });

  test('runs a code-based evaluator from the module Lambda pool and grants invoke on that function only', () => {
    const t = template({
      evaluators: { pii: CODE_CHECK },
      onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:pii'] } },
    });
    const evaluator = onlyResource(t, 'AWS::BedrockAgentCore::Evaluator');
    expect(evaluator.Properties.KmsKeyArn).toBeUndefined();
    expect(JSON.stringify(evaluator.Properties.EvaluatorConfig)).toContain('LambdaArn');
    const lambdaStatement = statement(evaluationPolicyStatements(t), 'CodeEvaluatorInvocation');
    expect(lambdaStatement).toMatchObject({ Action: ['lambda:InvokeFunction', 'lambda:GetFunction'] });
    expect(lambdaStatement?.Resource).toHaveLength(2);
  });

  test('alarms on score drops, by evaluator id or custom evaluator name, with late-score defaults', () => {
    const t = template({
      evaluators: { tool_boundary: JUDGE },
      onlineEvaluations: {
        support: {
          ...HARNESS_EVALUATION,
          evaluators: ['Builtin.Harmfulness', 'config:tool_boundary'],
          scoreAlarms: {
            'Builtin.Harmfulness': { threshold: 0.9 },
            'config:tool_boundary': { threshold: 0.95, statistic: 'Minimum' },
          },
        },
      },
      evaluationAlarms: { notificationTopicArn: EXISTING_TOPIC_ARN },
    });
    t.resourceCountIs('AWS::CloudWatch::Alarm', 2);
    t.allResourcesProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'Bedrock-AgentCore/Evaluations',
      ComparisonOperator: 'LessThanThreshold',
      Period: 300,
      EvaluationPeriods: 7,
      DatapointsToAlarm: 1,
      TreatMissingData: 'notBreaching',
      AlarmActions: [EXISTING_TOPIC_ARN],
      Dimensions: [{ Name: 'service.name', Value: Match.anyValue() }],
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'Builtin.Harmfulness',
      Statistic: 'Average',
      Threshold: 0.9,
      AlarmName: 'test-org-test-env-test-domain-test-module-evaluation-score-support-builtin-harmfulness',
    });
    const deployedName = String(onlyResource(t, 'AWS::BedrockAgentCore::Evaluator').Properties.EvaluatorName);
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: deployedName,
      Statistic: 'Minimum',
      Threshold: 0.95,
    });
    Annotations.fromStack(
      synth({
        onlineEvaluations: {
          support: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
        },
        evaluationAlarms: { notificationTopicArn: EXISTING_TOPIC_ARN },
      }).testStack,
    ).hasWarning('*', Match.stringLikeRegexp('evaluationAlarms.notificationTopicArn'));
  });

  test('creates a CMK-encrypted topic whose CloudWatch grant matches the score alarm names', () => {
    const t = template({
      onlineEvaluations: {
        support: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
      },
      evaluationAlarms: {
        createNotificationTopic: true,
        notificationEmails: ['security@example.com'],
        periodSeconds: 600,
        evaluationPeriods: 4,
        datapointsToAlarm: 2,
      },
    });
    t.resourceCountIs('AWS::SNS::Topic', 1);
    t.hasResourceProperties('AWS::CloudWatch::Alarm', { Period: 600, EvaluationPeriods: 4, DatapointsToAlarm: 2 });
    expect(JSON.stringify(t.toJSON())).toContain('test-org-test-env-test-domain-test-module-evaluation-score-*');
  });

  test('gives the guardrail and evaluation alarm topics distinct key-policy statements on the module key', () => {
    const t = template({
      guardrails: {
        g: {
          contentFilters: { hate: { inputStrength: 'HIGH', outputStrength: 'HIGH' } },
          interventionAlarm: { countThreshold: 5 },
        },
      },
      guardrailAlarms: { createNotificationTopic: true },
      onlineEvaluations: {
        support: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
      },
      evaluationAlarms: { createNotificationTopic: true },
    });
    t.resourceCountIs('AWS::SNS::Topic', 2);
    const sids = Object.values(t.findResources('AWS::KMS::Key')).flatMap(key =>
      (key.Properties.KeyPolicy.Statement as { Sid?: string }[]).flatMap(entry => entry.Sid ?? []),
    );
    expect(new Set(sids).size).toEqual(sids.length);
  });

  test('warns that an imported key must grant AgentCore decrypt for judge evaluators', () => {
    const annotations = Annotations.fromStack(
      synth({ evaluators: { tool_boundary: JUDGE }, kmsKeyArn: IMPORTED_KEY_ARN }).testStack,
    );
    annotations.hasWarning('*', Match.stringLikeRegexp('imported kmsKeyArn'));
  });

  test('warns that only the DEFAULT endpoint of a harness with a named endpoint is evaluated', () => {
    const app = new MdaaTestApp();
    new BedrockBuilderL3Construct(app.testStack, 'test-construct', {
      dataAdminRoles: [dataAdminRoleRef],
      roleHelper: new MdaaRoleHelper(app.testStack, app.naming),
      naming: app.naming,
      harnesses: { support: { ...HARNESSES.support, endpoint: { name: 'prod' } } },
      onlineEvaluations: { support: HARNESS_EVALUATION },
    });
    const annotations = Annotations.fromStack(app.testStack);
    annotations.hasWarning('*', Match.stringLikeRegexp('DEFAULT endpoint only'));
  });

  test('grants AgentCore decrypt on the key only when a judge runs in an online evaluation', () => {
    const keyPolicy = (props: SynthProps): string =>
      JSON.stringify(Object.values(template(props).findResources('AWS::KMS::Key'))[0].Properties.KeyPolicy);
    expect(keyPolicy({ evaluators: { tool_boundary: JUDGE } })).not.toContain('AllowAgentCoreEvaluationsDecrypt');
    // A judge exists, but the online evaluation runs only built-ins, so the service never decrypts it.
    expect(
      keyPolicy({ evaluators: { tool_boundary: JUDGE }, onlineEvaluations: { support: HARNESS_EVALUATION } }),
    ).not.toContain('AllowAgentCoreEvaluationsDecrypt');
    expect(
      keyPolicy({
        evaluators: { tool_boundary: JUDGE },
        onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:tool_boundary'] } },
      }),
    ).toContain('AllowAgentCoreEvaluationsDecrypt');
  });

  test('notifies a created topic whose grant covers the no-scores alarm name', () => {
    const t = template({
      onlineEvaluations: { support: NO_SCORES_ON },
      evaluationAlarms: { createNotificationTopic: true },
    });
    const topicId = Object.keys(t.findResources('AWS::SNS::Topic'))[0];
    const alarm = onlyResource(t, 'AWS::CloudWatch::Alarm').Properties;
    expect(alarm.AlarmActions).toEqual([{ Ref: topicId }]);
    const pattern = 'test-org-test-env-test-domain-test-module-evaluation-score-';
    expect(String(alarm.AlarmName).startsWith(pattern)).toBe(true);
    expect(JSON.stringify(t.findResources('AWS::SNS::TopicPolicy'))).toContain(`${pattern}*`);
  });

  test('creates no no-scores alarm when it is disabled, and then needs no evaluationAlarms', () => {
    template({ onlineEvaluations: { support: HARNESS_EVALUATION } }).resourceCountIs('AWS::CloudWatch::Alarm', 0);
  });

  test('adds the evaluation resources under one bedrock-evaluations construct', () => {
    const t = template({ evaluators: { tool_boundary: JUDGE }, onlineEvaluations: { support: HARNESS_EVALUATION } });
    const ids = [
      ...Object.keys(t.findResources('AWS::BedrockAgentCore::Evaluator')),
      ...Object.keys(t.findResources('AWS::BedrockAgentCore::OnlineEvaluationConfig')),
    ];
    expect(ids).toHaveLength(2);
    ids.forEach(id => expect(id).toMatch(/^testconstructbedrockevaluations/));
  });

  test('resolves a generated-function reference written with surrounding spaces', () => {
    const t = template({
      evaluators: { pii: { level: 'TRACE', codeBased: { lambda: ' generated-function:pii-check ' } } },
      onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:pii'] } },
    });
    const evaluator = onlyResource(t, 'AWS::BedrockAgentCore::Evaluator');
    expect(JSON.stringify(evaluator.Properties.EvaluatorConfig)).toMatch(/"LambdaArn":\{"Fn::GetAtt":\[/);
  });

  test('passes a function ARN in this stack through to the evaluator and its invoke grant', () => {
    const arn = 'arn:test-partition:lambda:test-region:test-account:function:shared-check';
    const t = template({
      evaluators: { shared: { level: 'TRACE', codeBased: { lambda: arn } } },
      onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:shared'] } },
    });
    const evaluator = onlyResource(t, 'AWS::BedrockAgentCore::Evaluator');
    expect(JSON.stringify(evaluator.Properties.EvaluatorConfig)).toContain(`"LambdaArn":"${arn}"`);
    expect(
      evaluationPolicyStatements(t).some(entry => JSON.stringify(entry.Resource) === JSON.stringify([arn, `${arn}:*`])),
    ).toBe(true);
  });

  describe('rejects at synth', () => {
    const cases: [string, SynthProps, RegExp][] = [
      [
        'a code evaluator with an unresolvable function',
        { evaluators: { c: { level: 'TRACE', codeBased: { lambda: 'generated-function:missing' } } } },
        /non-existent Generated Lambda function/,
      ],
      [
        'a code evaluator with a bare name',
        { evaluators: { c: { level: 'TRACE', codeBased: { lambda: 'my-function' } } } },
        /generated-function:<name> or a Lambda function ARN/,
      ],
      [
        'score alarms without evaluationAlarms',
        {
          onlineEvaluations: {
            e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
          },
        },
        /require the module-level evaluationAlarms block/,
      ],
      [
        'evaluationAlarms without score alarms',
        {
          onlineEvaluations: { e: HARNESS_EVALUATION },
          evaluationAlarms: { notificationTopicArn: EXISTING_TOPIC_ARN },
        },
        /no online evaluation has an alarm/,
      ],
      [
        'a created topic on an imported key',
        {
          onlineEvaluations: {
            e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
          },
          evaluationAlarms: { createNotificationTopic: true },
          kmsKeyArn: IMPORTED_KEY_ARN,
        },
        /cannot be used with kmsKeyArn/,
      ],
      [
        'a default no-scores alarm without evaluationAlarms',
        { onlineEvaluations: { e: NO_SCORES_ON } },
        /no-scores alarm, which is on unless .* require the module-level evaluationAlarms block/,
      ],
      [
        'a non-Lambda ARN for a code evaluator',
        { evaluators: { c: { level: 'TRACE', codeBased: { lambda: 'arn:aws:s3:::bucket' } } } },
        /generated-function:<name> or a Lambda function ARN/,
      ],
      [
        'an alarm window over one day',
        {
          onlineEvaluations: {
            e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
          },
          evaluationAlarms: { notificationTopicArn: EXISTING_TOPIC_ARN, periodSeconds: 3000, evaluationPeriods: 30 },
        },
        /evaluationAlarms\.periodSeconds x evaluationAlarms\.evaluationPeriods must not exceed/,
      ],
      [
        'an alarm period CloudWatch refuses',
        {
          onlineEvaluations: {
            e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
          },
          evaluationAlarms: { notificationTopicArn: EXISTING_TOPIC_ARN, periodSeconds: 45 },
        },
        /evaluationAlarms\.periodSeconds must be 1, 5, 10, 30, or a multiple of 60 seconds/,
      ],
      [
        'more alarm datapoints than evaluation periods',
        {
          onlineEvaluations: {
            e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
          },
          evaluationAlarms: { notificationTopicArn: EXISTING_TOPIC_ARN, evaluationPeriods: 2, datapointsToAlarm: 5 },
        },
        /evaluationAlarms\.datapointsToAlarm must be between 1 and 2/,
      ],
      [
        'a code evaluator with a wildcard function ARN',
        { evaluators: { c: { level: 'TRACE', codeBased: { lambda: 'arn:test-partition:lambda:*:*:function:*' } } } },
        /generated-function:<name> or a Lambda function ARN in this stack's partition, region and account/,
      ],
      [
        'a code evaluator with a function in another account',
        {
          evaluators: {
            c: {
              level: 'TRACE',
              codeBased: { lambda: 'arn:test-partition:lambda:test-region:222222222222:function:pii-check' },
            },
          },
        },
        /generated-function:<name> or a Lambda function ARN in this stack's partition, region and account/,
      ],
      [
        // The module key grant reads the list before the evaluation construct validates it.
        'an online evaluation with no evaluators list beside a judge, with the evaluation construct error',
        {
          evaluators: { judge: JUDGE },
          onlineEvaluations: {
            e: {
              agent: HARNESS_EVALUATION.agent,
              samplingPercentage: 10,
              noScoresAlarm: { enabled: false },
            } as unknown as OnlineEvaluationProps,
          },
        },
        /must list 1 to \d+ evaluators/,
      ],
      [
        'a config: evaluator reference when the module has no evaluators, with the evaluation construct error',
        { onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['config:missing'] } } },
        /references 'config:missing', which is not in this module's evaluators/,
      ],
    ];
    test.each(cases)('%s', (_label, props, message) => {
      expect(() => synth(props)).toThrow(message);
    });
  });
});
