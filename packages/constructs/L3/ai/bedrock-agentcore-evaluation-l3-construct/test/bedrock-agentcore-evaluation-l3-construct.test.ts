/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaStringParameter } from '@aws-mdaa/construct';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { Key } from 'aws-cdk-lib/aws-kms';
import {
  BedrockAgentcoreEvaluationL3Construct,
  EvaluatedHarnessRuntime,
  EvaluationAlarmSettings,
  EvaluatorLlmAsAJudgeProps,
  EvaluatorProps,
  NamedEvaluatorProps,
  NamedOnlineEvaluationProps,
  OnlineEvaluationProps,
} from '../lib';

// Exercises AgentCore evaluators and online evaluations: the hashed names that make an evaluator edit a
// replacement, the per-evaluation execution role scoped to one agent's log group, results written back
// to that log group, score alarms and the no-scores alarm. The synth-time guards are in
// constructor-exceptions.test.ts.

const HARNESSES: { [harnessName: string]: EvaluatedHarnessRuntime } = {
  support: { runtimeId: 'support_rt-AbCdEf1234', runtimeName: 'support_rt', hasNamedEndpoint: false },
};
const LAMBDA_ARN = 'arn:test-partition:lambda:test-region:test-account:function:pii-check';
const EXISTING_TOPIC_ARN = 'arn:test-partition:sns:test-region:test-account:security-alarms';
const ALARMS: EvaluationAlarmSettings = {
  alarmTopicArn: EXISTING_TOPIC_ARN,
  periodSeconds: 300,
  evaluationPeriods: 7,
  datapointsToAlarm: 1,
};
const IMPORTED_KEY_ARN = 'arn:test-partition:kms:test-region:test-account:key/1234abcd-12ab-34cd-56ef-1234567890ab';
const RUNTIME_ID = 'my_agent-AbCdEf1234';
const RUNTIME_SSM_REF = '{{resolve:ssm:/test-org/test-env/agentruntime/my-agent/id}}';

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
const CODE_CHECK: EvaluatorProps = { level: 'TRACE', codeBased: { lambda: LAMBDA_ARN } };

// The no-scores alarm is on by default and needs alarmSettings, so the shared fixture opts out; the
// no-scores tests turn it back on.
const HARNESS_EVALUATION: OnlineEvaluationProps = {
  agent: { harness: 'config:support' },
  samplingPercentage: 10,
  evaluators: ['Builtin.Harmfulness', 'Builtin.Stereotyping', 'Builtin.ToolSelectionAccuracy'],
  noScoresAlarm: { enabled: false },
};
const NO_SCORES_ON: OnlineEvaluationProps = { ...HARNESS_EVALUATION, noScoresAlarm: undefined };

interface SynthProps {
  readonly evaluators?: NamedEvaluatorProps;
  readonly onlineEvaluations?: NamedOnlineEvaluationProps;
  readonly alarmSettings?: EvaluationAlarmSettings;
  readonly harnesses?: { [harnessName: string]: EvaluatedHarnessRuntime };
  /** Encrypt with an imported key of this ARN instead of a key created in the stack. */
  readonly kmsKeyArn?: string;
}

function synth(props: SynthProps): MdaaTestApp {
  const testApp = new MdaaTestApp();
  const stack = testApp.testStack;
  const { kmsKeyArn, ...constructProps } = props;
  new BedrockAgentcoreEvaluationL3Construct(stack, 'test-construct', {
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    kmsKey: kmsKeyArn
      ? Key.fromKeyArn(stack, 'ImportedKey', kmsKeyArn)
      : new Key(stack, 'EvaluationKey', { enableKeyRotation: true }),
    harnesses: HARNESSES,
    ...constructProps,
  });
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

function evaluatorName(evaluators: NamedEvaluatorProps): string {
  return String(onlyResource(template({ evaluators }), 'AWS::BedrockAgentCore::Evaluator').Properties.EvaluatorName);
}

function onlineEvaluationName(props: SynthProps): string {
  return String(
    onlyResource(template(props), 'AWS::BedrockAgentCore::OnlineEvaluationConfig').Properties
      .OnlineEvaluationConfigName,
  );
}

describe('BedrockAgentcoreEvaluationL3Construct', () => {
  test('creates no evaluation resources when none are configured', () => {
    const t = template({});
    t.resourceCountIs('AWS::BedrockAgentCore::Evaluator', 0);
    t.resourceCountIs('AWS::BedrockAgentCore::OnlineEvaluationConfig', 0);
  });

  test('evaluates a harness through its runtime log group and writes results back to it', () => {
    const t = template({ onlineEvaluations: { support: HARNESS_EVALUATION } });
    t.hasResourceProperties('AWS::BedrockAgentCore::OnlineEvaluationConfig', {
      DataSourceConfig: {
        CloudWatchLogs: {
          LogGroupNames: ['/aws/bedrock-agentcore/runtimes/support_rt-AbCdEf1234-DEFAULT'],
          ServiceNames: ['support_rt.DEFAULT'],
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

  test('reads a runtime id from SSM through a parameter so the runtime name can be split from it', () => {
    const t = template({
      onlineEvaluations: {
        runtime: { ...HARNESS_EVALUATION, agent: { runtime: { id: RUNTIME_SSM_REF, endpoint: 'prod' } } },
      },
    });
    const parameters = t.toJSON().Parameters as Record<string, { Type: string; Default: string }>;
    const [parameterId] = Object.entries(parameters).find(
      ([, parameter]) => parameter.Default === '/test-org/test-env/agentruntime/my-agent/id',
    ) ?? [undefined];
    expect(parameterId).toBeDefined();
    t.hasResourceProperties('AWS::BedrockAgentCore::OnlineEvaluationConfig', {
      DataSourceConfig: {
        CloudWatchLogs: {
          LogGroupNames: [{ 'Fn::Join': ['', ['/aws/bedrock-agentcore/runtimes/', { Ref: parameterId }, '-prod']] }],
          ServiceNames: [
            { 'Fn::Join': ['', [{ 'Fn::Select': [0, { 'Fn::Split': ['-', { Ref: parameterId }] }] }, '.prod']] },
          ],
        },
      },
    });
  });

  test('derives a literal runtime id name at synth and defaults the endpoint to DEFAULT', () => {
    const t = template({
      onlineEvaluations: { runtime: { ...HARNESS_EVALUATION, agent: { runtime: { id: RUNTIME_ID } } } },
    });
    t.hasResourceProperties('AWS::BedrockAgentCore::OnlineEvaluationConfig', {
      DataSourceConfig: {
        CloudWatchLogs: {
          LogGroupNames: [`/aws/bedrock-agentcore/runtimes/${RUNTIME_ID}-DEFAULT`],
          ServiceNames: ['my_agent.DEFAULT'],
        },
      },
    });
  });

  test('scopes the execution role to the evaluated agent log group, with the documented trust', () => {
    const t = template({
      onlineEvaluations: { runtime: { ...HARNESS_EVALUATION, agent: { runtime: { id: RUNTIME_ID } } } },
    });
    const logGroupArn = `arn:test-partition:logs:test-region:test-account:log-group:/aws/bedrock-agentcore/runtimes/${RUNTIME_ID}-DEFAULT`;
    const statements = evaluationPolicyStatements(t);
    expect(statement(statements, 'AgentTraceRead')).toMatchObject({
      Action: ['logs:StartQuery', 'logs:GetQueryResults'],
      Resource: [logGroupArn, `${logGroupArn}:*`],
    });
    expect(statement(statements, 'EvaluationResultWrite')).toMatchObject({
      Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      Resource: `${logGroupArn}:*`,
    });
    expect(statement(statements, 'CloudWatchLogsDescribe')).toMatchObject({
      Resource: 'arn:test-partition:logs:test-region:test-account:log-group:*',
    });
    // Built-in evaluators run on service capacity: no model or Lambda grant.
    expect(statement(statements, 'BedrockJudgeModelInvocation')).toBeUndefined();
    expect(statement(statements, 'CodeEvaluatorInvocation')).toBeUndefined();
    expect(JSON.stringify(statements)).not.toContain('"Resource":"*"');
    t.hasResourceProperties('AWS::IAM::Role', {
      // The naming convention truncates the name to IAM's 64 characters with a hash.
      RoleName: Match.stringLikeRegexp('^test-org-test-env-test-domain-test-module-agentcore-ev'),
      AssumeRolePolicyDocument: {
        Statement: [
          {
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
          },
        ],
      },
    });
  });

  test('creates the online evaluation after its permissions', () => {
    const t = template({ onlineEvaluations: { support: HARNESS_EVALUATION } });
    const config = Object.values(t.findResources('AWS::BedrockAgentCore::OnlineEvaluationConfig'))[0];
    const policyId = Object.keys(t.findResources('AWS::IAM::ManagedPolicy')).find(id =>
      id.includes('onlineevaluation'),
    );
    expect(policyId).toBeDefined();
    expect(config.DependsOn).toEqual(expect.arrayContaining([policyId]));
  });

  test('encrypts a judge with the given key, leaves its policy alone, and grants only its model', () => {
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
    // The composing module owns the key and grants AgentCore decrypt on it.
    expect(JSON.stringify(t.findResources('AWS::KMS::Key'))).not.toContain('bedrock-agentcore.amazonaws.com');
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

  // Temperature and topP sit in separate cases: some judge models reject both in one request.
  test.each([
    ['maxTokens and temperature', { maxTokens: 512, temperature: 0 }, { MaxTokens: 512, Temperature: 0 }],
    ['maxTokens and topP', { maxTokens: 256, topP: 0.9 }, { MaxTokens: 256, TopP: 0.9 }],
  ])('passes a judge inferenceConfig of %s to the evaluator model config', (_, inferenceConfig, expected) => {
    const t = template({ evaluators: { tool_boundary: { ...JUDGE, llmAsAJudge: { ...JUDGE_LLM, inferenceConfig } } } });
    t.hasResourceProperties('AWS::BedrockAgentCore::Evaluator', {
      EvaluatorConfig: {
        LlmAsAJudge: {
          ModelConfig: { BedrockEvaluatorModelConfig: { ModelId: JUDGE_LLM.modelId, InferenceConfig: expected } },
        },
      },
    });
  });

  test('sets a session timeout on the online evaluation rule only when sessionTimeoutMinutes is given', () => {
    const rule = (props: OnlineEvaluationProps): Record<string, unknown> =>
      onlyResource(template({ onlineEvaluations: { support: props } }), 'AWS::BedrockAgentCore::OnlineEvaluationConfig')
        .Properties.Rule as Record<string, unknown>;
    expect(rule({ ...HARNESS_EVALUATION, sessionTimeoutMinutes: 30 })).toEqual({
      SamplingConfig: { SamplingPercentage: 10 },
      SessionConfig: { SessionTimeoutMinutes: 30 },
    });
    expect(rule(HARNESS_EVALUATION)).toEqual({ SamplingConfig: { SamplingPercentage: 10 } });
  });

  test('runs a code-based evaluator on its Lambda function and grants invoke on that function only', () => {
    const t = template({
      evaluators: { pii: CODE_CHECK },
      onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:pii'] } },
    });
    const evaluator = onlyResource(t, 'AWS::BedrockAgentCore::Evaluator');
    expect(evaluator.Properties.KmsKeyArn).toBeUndefined();
    expect(evaluator.Properties.EvaluatorConfig).toEqual({ CodeBased: { LambdaConfig: { LambdaArn: LAMBDA_ARN } } });
    expect(statement(evaluationPolicyStatements(t), 'CodeEvaluatorInvocation')).toMatchObject({
      Action: ['lambda:InvokeFunction', 'lambda:GetFunction'],
      Resource: [LAMBDA_ARN, `${LAMBDA_ARN}:*`],
    });
  });

  test('renames, and so replaces, a custom evaluator when its configuration changes', () => {
    const original = evaluatorName({ tool_boundary: JUDGE });
    expect(original).toMatch(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/);
    expect(original).toMatch(/_[0-9a-f]{8}$/);
    const edited = evaluatorName({
      tool_boundary: { ...JUDGE, llmAsAJudge: { ...JUDGE_LLM, instructions: 'Stricter. {context}' } },
    });
    expect(edited).not.toEqual(original);
    // Reordering keys is not a change.
    const reordered = evaluatorName({
      tool_boundary: { llmAsAJudge: JUDGE_LLM, level: 'TRACE', description: JUDGE.description },
    });
    expect(reordered).toEqual(original);
  });

  test('renames the online evaluation when its evaluator set changes, not when sampling does', () => {
    const base = { evaluators: { tool_boundary: JUDGE } };
    const withJudge = { ...HARNESS_EVALUATION, evaluators: ['config:tool_boundary'] };
    const original = onlineEvaluationName({ ...base, onlineEvaluations: { support: withJudge } });
    expect(
      onlineEvaluationName({ ...base, onlineEvaluations: { support: { ...withJudge, samplingPercentage: 50 } } }),
    ).toEqual(original);
    const editedJudge = { ...JUDGE, description: 'Edited' };
    expect(
      onlineEvaluationName({ evaluators: { tool_boundary: editedJudge }, onlineEvaluations: { support: withJudge } }),
    ).not.toEqual(original);
    expect(
      onlineEvaluationName({
        ...base,
        onlineEvaluations: { support: { ...withJudge, evaluators: ['config:tool_boundary', 'Builtin.Harmfulness'] } },
      }),
    ).not.toEqual(original);
  });

  test('publishes evaluator and online evaluation ids to SSM', () => {
    const t = template({ evaluators: { tool_boundary: JUDGE }, onlineEvaluations: { support: HARNESS_EVALUATION } });
    const names = Object.values(t.findResources('AWS::SSM::Parameter')).map(parameter =>
      String(parameter.Properties.Name),
    );
    expect(names).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/\/evaluator\/tool_boundary\/id$/),
        expect.stringMatching(/\/evaluator\/tool_boundary\/arn$/),
        expect.stringMatching(/\/onlineevaluation\/support\/id$/),
        expect.stringMatching(/\/onlineevaluation\/support\/arn$/),
      ]),
    );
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
      alarmSettings: ALARMS,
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
  });

  test('warns that only the DEFAULT endpoint of a harness with a named endpoint is evaluated', () => {
    const annotations = Annotations.fromStack(
      synth({
        harnesses: { support: { ...HARNESSES.support, hasNamedEndpoint: true } },
        onlineEvaluations: { support: HARNESS_EVALUATION },
      }).testStack,
    );
    annotations.hasWarning('*', Match.stringLikeRegexp('DEFAULT endpoint only'));
    // Warning ids carry this package's prefix, which a deployment acknowledges them by.
    annotations.hasWarning(
      '*',
      Match.stringLikeRegexp('ack: @aws-mdaa/bedrock-agentcore-evaluation:evaluationHarnessDefaultEndpointOnly'),
    );
    const unnamed = Annotations.fromStack(synth({ onlineEvaluations: { support: HARNESS_EVALUATION } }).testStack);
    unnamed.hasNoWarning('*', Match.stringLikeRegexp('DEFAULT endpoint only'));
  });

  test('lets the role set index policies on the agent log group and aws/spans, but read only the agent log group', () => {
    const t = template({
      onlineEvaluations: { runtime: { ...HARNESS_EVALUATION, agent: { runtime: { id: RUNTIME_ID } } } },
    });
    const statements = evaluationPolicyStatements(t);
    const spans = 'arn:test-partition:logs:test-region:test-account:log-group:aws/spans';
    expect(statement(statements, 'AgentTraceIndexPolicy')?.Resource).toEqual(
      expect.arrayContaining([spans, `${spans}:*`]),
    );
    expect(JSON.stringify(statement(statements, 'AgentTraceRead'))).not.toContain('aws/spans');
  });

  test('replaces a judge when its encryption key changes, and describes an evaluator by its config name', () => {
    const undescribed = { ...JUDGE, description: undefined };
    const evaluator = onlyResource(
      template({ evaluators: { tool_boundary: undescribed } }),
      'AWS::BedrockAgentCore::Evaluator',
    );
    expect(evaluator.Properties.Description).toEqual('Evaluator tool_boundary');
    const imported = onlyResource(
      template({ evaluators: { tool_boundary: undescribed }, kmsKeyArn: IMPORTED_KEY_ARN }),
      'AWS::BedrockAgentCore::Evaluator',
    );
    expect(imported.Properties.EvaluatorName).not.toEqual(evaluator.Properties.EvaluatorName);
    // A code-based evaluator is not encrypted, so the key does not rename it.
    const codeImported = onlyResource(
      template({ evaluators: { pii: CODE_CHECK }, kmsKeyArn: IMPORTED_KEY_ARN }),
      'AWS::BedrockAgentCore::Evaluator',
    );
    expect(codeImported.Properties.EvaluatorName).toEqual(evaluatorName({ pii: CODE_CHECK }));
  });

  test('names evaluators and online evaluations the same on every synth when an input is an SSM token', () => {
    // CDK numbers tokens from a random start, so a name hashed from token text would change every synth.
    const synthNames = (): string[] => {
      const app = new MdaaTestApp();
      const stack = app.testStack;
      new BedrockAgentcoreEvaluationL3Construct(stack, 'test-construct', {
        naming: app.naming,
        roleHelper: new MdaaRoleHelper(stack, app.naming),
        kmsKey: Key.fromKeyArn(
          stack,
          'ImportedKey',
          MdaaStringParameter.valueForStringParameter(stack, '/test/shared/kms/arn'),
        ),
        harnesses: HARNESSES,
        evaluators: {
          tool_boundary: JUDGE,
          code: {
            level: 'TRACE',
            codeBased: { lambda: MdaaStringParameter.valueForStringParameter(stack, '/test/shared/fn/arn') },
          },
        },
        onlineEvaluations: { support: { ...HARNESS_EVALUATION, evaluators: ['config:tool_boundary', 'config:code'] } },
      });
      const t = Template.fromStack(stack);
      return [
        ...Object.values(t.findResources('AWS::BedrockAgentCore::Evaluator')).map(r =>
          String(r.Properties.EvaluatorName),
        ),
        String(onlyResource(t, 'AWS::BedrockAgentCore::OnlineEvaluationConfig').Properties.OnlineEvaluationConfigName),
      ];
    };
    expect(synthNames()).toEqual(synthNames());
  });

  test('creates a no-scores alarm by default: 24 hourly periods with no score from any evaluator', () => {
    const t = template({
      onlineEvaluations: { support: NO_SCORES_ON },
      alarmSettings: ALARMS,
    });
    const alarm = onlyResource(t, 'AWS::CloudWatch::Alarm').Properties;
    expect(alarm).toMatchObject({
      AlarmName: 'test-org-test-env-test-domain-test-module-evaluation-score-support-no-scores',
      ComparisonOperator: 'LessThanThreshold',
      Threshold: 1,
      EvaluationPeriods: 24,
      DatapointsToAlarm: 24,
      TreatMissingData: 'breaching',
      AlarmActions: [EXISTING_TOPIC_ARN],
      WarmUpConfiguration: { WarmUpPeriodDurationInMinutes: 1440, OnlyStartEvaluatingAfterWarmUpPeriodEnds: true },
    });
    expect(String(alarm.AlarmDescription)).toContain('no score in the last 24 hours');
    expect(String(alarm.AlarmDescription)).toContain('silent for the first 24 hours after it was created');
    const metrics = alarm.Metrics as Record<string, unknown>[];
    expect(metrics.filter(metric => metric.MetricStat)).toEqual(
      ['Builtin.Harmfulness', 'Builtin.Stereotyping', 'Builtin.ToolSelectionAccuracy'].map((name, index) =>
        expect.objectContaining({
          Id: `m${index}`,
          ReturnData: false,
          MetricStat: expect.objectContaining({
            Metric: expect.objectContaining({ MetricName: name, Namespace: 'Bedrock-AgentCore/Evaluations' }),
            Stat: 'SampleCount',
            Period: 3600,
          }),
        }),
      ),
    );
    // Every metric is read under the service name the online evaluation scores.
    const config = onlyResource(t, 'AWS::BedrockAgentCore::OnlineEvaluationConfig').Properties as {
      DataSourceConfig: { CloudWatchLogs: { ServiceNames: unknown[] } };
    };
    const [serviceName] = config.DataSourceConfig.CloudWatchLogs.ServiceNames;
    metrics
      .filter(metric => metric.MetricStat)
      .forEach(metric =>
        expect((metric.MetricStat as { Metric: { Dimensions: unknown } }).Metric.Dimensions).toEqual([
          { Name: 'service.name', Value: serviceName },
        ]),
      );
    expect(metrics.find(metric => metric.ReturnData === true)).toMatchObject({
      Id: 'scores',
      Expression: 'FILL(m0, 0) + FILL(m1, 0) + FILL(m2, 0)',
    });
  });

  test('takes the no-scores window from windowHours and skips categorical evaluators', () => {
    const categorical: EvaluatorProps = {
      ...JUDGE,
      llmAsAJudge: { ...JUDGE_LLM, ratingScale: { categorical: [{ label: 'a', definition: 'b' }] } },
    };
    const t = template({
      evaluators: { cat: categorical },
      onlineEvaluations: {
        support: {
          ...NO_SCORES_ON,
          evaluators: ['config:cat', 'Builtin.Harmfulness'],
          noScoresAlarm: { windowHours: 72 },
        },
      },
      alarmSettings: ALARMS,
    });
    const alarm = onlyResource(t, 'AWS::CloudWatch::Alarm').Properties;
    // CloudWatch's longest warm-up is 48 hours, shorter than this window.
    expect(alarm).toMatchObject({
      EvaluationPeriods: 72,
      DatapointsToAlarm: 72,
      WarmUpConfiguration: { WarmUpPeriodDurationInMinutes: 2880, OnlyStartEvaluatingAfterWarmUpPeriodEnds: true },
    });
    const metrics = (alarm.Metrics as Record<string, unknown>[]).filter(metric => metric.MetricStat);
    expect(metrics.map(metric => (metric.MetricStat as { Metric: { MetricName: string } }).Metric.MetricName)).toEqual([
      'Builtin.Harmfulness',
    ]);
  });

  test.each([
    [1, 60],
    [168, 2880],
  ])('accepts a no-scores window of %p hours, warming up for %p minutes', (windowHours, warmUpMinutes) => {
    const t = template({
      onlineEvaluations: { support: { ...NO_SCORES_ON, noScoresAlarm: { windowHours } } },
      alarmSettings: ALARMS,
    });
    const alarm = onlyResource(t, 'AWS::CloudWatch::Alarm').Properties;
    expect(alarm).toMatchObject({
      EvaluationPeriods: windowHours,
      DatapointsToAlarm: windowHours,
      WarmUpConfiguration: { WarmUpPeriodDurationInMinutes: warmUpMinutes },
    });
    const hours = windowHours === 1 ? '1 hour' : '48 hours';
    expect(String(alarm.AlarmDescription)).toContain(`silent for the first ${hours} after it was created`);
  });

  test('watches at most 10 score metrics, the limit of a metric math alarm', () => {
    const evaluators = Array.from({ length: 12 }, (_, index) => `Builtin.E${index}`);
    const t = template({
      onlineEvaluations: { support: { ...NO_SCORES_ON, evaluators } },
      alarmSettings: ALARMS,
    });
    const metrics = onlyResource(t, 'AWS::CloudWatch::Alarm').Properties.Metrics as Record<string, unknown>[];
    expect(
      metrics
        .filter(metric => metric.MetricStat)
        .map(metric => (metric.MetricStat as { Metric: { MetricName: string } }).Metric.MetricName),
    ).toEqual(evaluators.slice(0, 10));
  });

  test('warns when the no-scores alarm cannot watch every numeric evaluator', () => {
    const props = (count: number): SynthProps => ({
      onlineEvaluations: {
        support: { ...NO_SCORES_ON, evaluators: Array.from({ length: count }, (_, index) => `Builtin.E${index}`) },
      },
      alarmSettings: ALARMS,
    });
    const warning = Match.stringLikeRegexp('watches its first 10 numeric evaluators of 11');
    const cut = Annotations.fromStack(synth(props(11)).testStack);
    cut.hasWarning('*', warning);
    const uncut = Annotations.fromStack(synth(props(10)).testStack);
    uncut.hasNoWarning('*', Match.stringLikeRegexp('watches its first'));
  });

  test('warns when online evaluations with an alarm score one agent with the same evaluator', () => {
    const warnings = (onlineEvaluations: NamedOnlineEvaluationProps, alarmSettings?: EvaluationAlarmSettings) =>
      Annotations.fromStack(synth({ onlineEvaluations, alarmSettings }).testStack);
    const harmfulnessOnly = { ...HARNESS_EVALUATION, evaluators: ['Builtin.Harmfulness'] };
    const alarmed = warnings({ a: NO_SCORES_ON, b: harmfulnessOnly }, ALARMS);
    alarmed.hasWarning(
      '*',
      Match.stringLikeRegexp("Online evaluations 'a', 'b' score the same agent with Builtin.Harmfulness, so"),
    );
    // Neither evaluation alarms, so the shared metric misleads nothing.
    const unalarmed = warnings({ a: HARNESS_EVALUATION, b: harmfulnessOnly });
    unalarmed.hasNoWarning('*', Match.stringLikeRegexp('score the same agent'));
    const distinct = warnings(
      { a: { ...NO_SCORES_ON, evaluators: ['Builtin.Stereotyping'] }, b: harmfulnessOnly },
      ALARMS,
    );
    distinct.hasNoWarning('*', Match.stringLikeRegexp('score the same agent'));
  });

  test('keeps a score alarm on config:no_scores apart from the no-scores alarm, as the naming does', () => {
    const t = template({
      evaluators: { no_scores: CODE_CHECK },
      onlineEvaluations: {
        e: {
          ...NO_SCORES_ON,
          evaluators: ['config:no_scores'],
          scoreAlarms: { 'config:no_scores': { threshold: 0.5 } },
        },
      },
      alarmSettings: ALARMS,
    });
    const names = Object.values(t.findResources('AWS::CloudWatch::Alarm')).map(alarm => alarm.Properties.AlarmName);
    expect(names.sort()).toEqual([
      'test-org-test-env-test-domain-test-module-evaluation-score-e-no-scores',
      'test-org-test-env-test-domain-test-module-evaluation-score-e-no_scores',
    ]);
  });

  test('creates the score alarms and the no-scores alarm of one evaluation side by side', () => {
    const t = template({
      onlineEvaluations: {
        support: { ...NO_SCORES_ON, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
      },
      alarmSettings: ALARMS,
    });
    const names = Object.values(t.findResources('AWS::CloudWatch::Alarm')).map(alarm => alarm.Properties.AlarmName);
    expect(names.sort()).toEqual([
      'test-org-test-env-test-domain-test-module-evaluation-score-support-builtin-harmfulness',
      'test-org-test-env-test-domain-test-module-evaluation-score-support-no-scores',
    ]);
  });

  test('creates no no-scores alarm when it is disabled, and then needs no alarmSettings', () => {
    template({ onlineEvaluations: { support: HARNESS_EVALUATION } }).resourceCountIs('AWS::CloudWatch::Alarm', 0);
  });

  test('checks every alarm name against the pattern a created topic grants, and notifies that topic', () => {
    const pattern = 'test-org-test-env-test-domain-test-module-evaluation-score-*';
    const t = template({
      onlineEvaluations: {
        support: { ...NO_SCORES_ON, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.9 } } },
      },
      alarmSettings: { ...ALARMS, alarmNamePattern: pattern },
    });
    t.resourceCountIs('AWS::CloudWatch::Alarm', 2);
    t.allResourcesProperties('AWS::CloudWatch::Alarm', { AlarmActions: [EXISTING_TOPIC_ARN] });
    expect(() =>
      template({
        onlineEvaluations: { support: NO_SCORES_ON },
        alarmSettings: { ...ALARMS, alarmNamePattern: 'some-other-prefix-*' },
      }),
    ).toThrow(/some-other-prefix-\*/);
  });
});
