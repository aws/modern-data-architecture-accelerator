/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { App, Aws, Fn, Lazy, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Key } from 'aws-cdk-lib/aws-kms';
import {
  BedrockAgentcoreEvaluationL3Construct,
  BedrockAgentcoreEvaluationL3ConstructProps,
  EvaluationAlarmSettings,
  EvaluatorLlmAsAJudgeProps,
  EvaluatorProps,
  OnlineEvaluationProps,
} from '../lib';

// Every config the construct rejects at synth, with an error naming the offending key: values
// CloudFormation or the service would reject, and configs that would deploy an evaluation or alarm that
// silently never works.

type SynthProps = Partial<
  Pick<BedrockAgentcoreEvaluationL3ConstructProps, 'evaluators' | 'onlineEvaluations' | 'alarmSettings'>
>;

const LAMBDA_ARN = 'arn:test-partition:lambda:test-region:test-account:function:pii-check';
const ALARMS: EvaluationAlarmSettings = {
  alarmTopicArn: 'arn:test-partition:sns:test-region:test-account:security-alarms',
  periodSeconds: 300,
  evaluationPeriods: 7,
  datapointsToAlarm: 1,
};
const RUNTIME_ID = 'my_agent-AbCdEf1234';
const JUDGE_LLM: EvaluatorLlmAsAJudgeProps = {
  modelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
  instructions: 'Did the agent use a tool outside its approved task? {context} {assistant_turn}',
  ratingScale: { numerical: [{ value: 1, label: 'Within boundary', definition: 'Every tool call served the task.' }] },
};
const JUDGE: EvaluatorProps = { level: 'TRACE', llmAsAJudge: JUDGE_LLM };
const CODE_CHECK: EvaluatorProps = { level: 'TRACE', codeBased: { lambda: LAMBDA_ARN } };
const HARNESS_EVALUATION: OnlineEvaluationProps = {
  agent: { harness: 'config:support' },
  samplingPercentage: 10,
  evaluators: ['Builtin.Harmfulness', 'Builtin.Stereotyping', 'Builtin.ToolSelectionAccuracy'],
  noScoresAlarm: { enabled: false },
};
const NO_SCORES_ON: OnlineEvaluationProps = { ...HARNESS_EVALUATION, noScoresAlarm: undefined };
// The config types make each exclusive pair a union, so "neither" needs a cast. A config that skipped
// the schema can still send it, which is why the construct checks it again.
const judgeWithScale = (ratingScale: unknown): EvaluatorProps => ({
  ...JUDGE,
  llmAsAJudge: { ...JUDGE_LLM, ratingScale: ratingScale as EvaluatorLlmAsAJudgeProps['ratingScale'] },
});
const evaluationWithAgent = (agent: unknown): OnlineEvaluationProps => ({
  ...HARNESS_EVALUATION,
  agent: agent as OnlineEvaluationProps['agent'],
});
const codeCheckOn = (lambda: string): SynthProps => ({ evaluators: { c: { level: 'TRACE', codeBased: { lambda } } } });

function synth(props: SynthProps, stackOf: (app: MdaaTestApp) => Stack = app => app.testStack): Stack {
  const testApp = new MdaaTestApp();
  const stack = stackOf(testApp);
  new BedrockAgentcoreEvaluationL3Construct(stack, 'evaluations', {
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    kmsKey: new Key(stack, 'EvaluationKey', { enableKeyRotation: true }),
    harnesses: { support: { runtimeId: 'support_rt-AbCdEf1234', runtimeName: 'support_rt', hasNamedEndpoint: false } },
    ...props,
  });
  return stack;
}

/** Constructs, then synthesizes, which runs the checks on a token's resolved form. */
function synthAndValidate(props: SynthProps, stackOf?: (app: MdaaTestApp) => Stack): void {
  Template.fromStack(synth(props, stackOf));
}

describe('BedrockAgentcoreEvaluationL3Construct constructor exceptions', () => {
  const cases: [string, SynthProps, RegExp][] = [
    [
      'an evaluator with both configs',
      { evaluators: { both: { ...JUDGE, codeBased: CODE_CHECK.codeBased } } },
      /exactly one of llmAsAJudge or codeBased/,
    ],
    [
      'an evaluator with neither config',
      { evaluators: { none: { level: 'TRACE' } as unknown as EvaluatorProps } },
      /exactly one of llmAsAJudge or codeBased/,
    ],
    [
      'an unknown level',
      { evaluators: { bad: { ...CODE_CHECK, level: 'TURN' as EvaluatorProps['level'] } } },
      /level must be one of/,
    ],
    ['an invalid evaluator name', { evaluators: { '1bad': CODE_CHECK } }, /Evaluator name '1bad'/],
    [
      'a description over 200 characters',
      { evaluators: { long: { ...CODE_CHECK, description: 'x'.repeat(201) } } },
      /description must be 1 to 200/,
    ],
    [
      'a judge without instructions',
      { evaluators: { j: { ...JUDGE, llmAsAJudge: { ...JUDGE_LLM, instructions: ' ' } } } },
      /instructions is required/,
    ],
    [
      'an application inference profile judge',
      {
        evaluators: {
          j: {
            ...JUDGE,
            llmAsAJudge: {
              ...JUDGE_LLM,
              modelId: 'arn:test-partition:bedrock:test-region:test-account:application-inference-profile/abc',
            },
          },
        },
      },
      /application inference profile/,
    ],
    [
      'a rating scale with both kinds',
      {
        evaluators: {
          j: {
            ...JUDGE,
            llmAsAJudge: {
              ...JUDGE_LLM,
              ratingScale: {
                numerical: [{ value: 1, label: 'a', definition: 'b' }],
                categorical: [{ label: 'a', definition: 'b' }],
              },
            },
          },
        },
      },
      /exactly one of numerical or categorical/,
    ],
    [
      'a rating scale with neither kind',
      { evaluators: { j: judgeWithScale({}) } },
      /exactly one of numerical or categorical, with at least one entry/,
    ],
    [
      'an empty numerical rating scale',
      { evaluators: { j: judgeWithScale({ numerical: [] }) } },
      /exactly one of numerical or categorical, with at least one entry/,
    ],
    [
      'an empty categorical rating scale',
      { evaluators: { j: judgeWithScale({ categorical: [] }) } },
      /exactly one of numerical or categorical, with at least one entry/,
    ],
    [
      'a code evaluator with a bare name',
      { evaluators: { c: { level: 'TRACE', codeBased: { lambda: 'my-function' } } } },
      /lambda must be a Lambda function ARN in this stack's partition, region and account, with no wildcard \(got 'my-function'\)/,
    ],
    [
      'a code evaluator timeout over 300',
      {
        evaluators: {
          c: { level: 'TRACE', codeBased: { lambda: LAMBDA_ARN, timeoutSeconds: 301 } },
        },
      },
      /timeoutSeconds must be a whole number from 1 to 300/,
    ],
    [
      'an agent with both harness and runtime',
      {
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, agent: { harness: 'config:support', runtime: { id: RUNTIME_ID } } },
        },
      },
      /exactly one of harness or runtime/,
    ],
    [
      'an agent with neither harness nor runtime',
      { onlineEvaluations: { e: evaluationWithAgent({}) } },
      /Online evaluation 'e' agent must set exactly one of harness or runtime/,
    ],
    [
      'an online evaluation without an agent',
      { onlineEvaluations: { e: evaluationWithAgent(undefined) } },
      /Online evaluation 'e' agent must set exactly one of harness or runtime/,
    ],
    [
      'an unknown harness',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, agent: { harness: 'config:nope' } } } },
      /naming a harness in this module/,
    ],
    [
      'a malformed runtime id',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, agent: { runtime: { id: 'my-agent' } } } } },
      /runtime.id must be an ssm: reference/,
    ],
    [
      'an invalid endpoint',
      {
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, agent: { runtime: { id: RUNTIME_ID, endpoint: 'prod-1' } } },
        },
      },
      /runtime.endpoint must match/,
    ],
    [
      'sampling below 0.01',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, samplingPercentage: 0 } } },
      /samplingPercentage must be from 0.01 to 100/,
    ],
    [
      'sampling above 100',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, samplingPercentage: 101 } } },
      /samplingPercentage must be from 0.01 to 100/,
    ],
    [
      'sampling that is not a number',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, samplingPercentage: Number.NaN } } },
      /samplingPercentage must be from 0.01 to 100 \(got NaN\)/,
    ],
    [
      'no evaluators',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: [] } } },
      /must list 1 to 25 evaluators/,
    ],
    [
      'more than 25 evaluators',
      {
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, evaluators: Array.from({ length: 26 }, (_, i) => `Builtin.E${i}`) },
        },
      },
      /must list 1 to 25 evaluators/,
    ],
    [
      'a duplicated evaluator',
      {
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, evaluators: ['Builtin.Harmfulness', 'Builtin.Harmfulness'] },
        },
      },
      /must not list an evaluator twice/,
    ],
    [
      'an unknown custom evaluator',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['config:missing'] } } },
      /not in this module's evaluators/,
    ],
    [
      'a bare custom evaluator id',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['my_judge-AbCdEf1234'] } } },
      /must be a built-in id/,
    ],
    [
      'a session timeout over 60',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, sessionTimeoutMinutes: 61 } } },
      /sessionTimeoutMinutes must be a whole number from 1 to 60/,
    ],
    [
      'a score alarm on an unlisted evaluator',
      {
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Correctness': { threshold: 0.5 } } },
        },
        alarmSettings: ALARMS,
      },
      /is not listed in its evaluators/,
    ],
    [
      'a score alarm without a threshold',
      {
        onlineEvaluations: { e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': {} as never } } },
        alarmSettings: ALARMS,
      },
      /threshold must be a number/,
    ],
    [
      'a score alarm statistic other than Average or Minimum',
      {
        onlineEvaluations: {
          e: {
            ...HARNESS_EVALUATION,
            scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.5, statistic: 'Maximum' as never } },
          },
        },
        alarmSettings: ALARMS,
      },
      /scoreAlarms 'Builtin.Harmfulness'.statistic must be one of Average, Minimum\./,
    ],
    [
      'a score alarm on a categorical evaluator',
      {
        evaluators: {
          cat: {
            ...JUDGE,
            llmAsAJudge: { ...JUDGE_LLM, ratingScale: { categorical: [{ label: 'a', definition: 'b' }] } },
          },
        },
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, evaluators: ['config:cat'], scoreAlarms: { 'config:cat': { threshold: 0.5 } } },
        },
        alarmSettings: ALARMS,
      },
      /categorical evaluator publishes no score metric/,
    ],
    [
      'a no-scores window over 168 hours',
      {
        onlineEvaluations: { e: { ...NO_SCORES_ON, noScoresAlarm: { windowHours: 169 } } },
        alarmSettings: ALARMS,
      },
      /windowHours must be a whole number from 1 to 168/,
    ],
    [
      'a no-scores window of 0 hours',
      {
        onlineEvaluations: { e: { ...NO_SCORES_ON, noScoresAlarm: { windowHours: 0 } } },
        alarmSettings: ALARMS,
      },
      /windowHours must be a whole number from 1 to 168 \(got 0\)/,
    ],
    [
      'an invalid no-scores window on a disabled alarm',
      { onlineEvaluations: { e: { ...NO_SCORES_ON, noScoresAlarm: { enabled: false, windowHours: 500 } } } },
      /windowHours must be a whole number from 1 to 168 \(got 500\)/,
    ],
    [
      "evaluations 'x' and 'x-no-scores', whose construct ids collide",
      {
        onlineEvaluations: { x: NO_SCORES_ON, 'x-no-scores': HARNESS_EVALUATION },
        alarmSettings: ALARMS,
      },
      /Online evaluation 'x' noScoresAlarm and Online evaluation 'x-no-scores' would both create the construct id 'online-evaluation-x-no-scores'/,
    ],
    [
      "a score alarm on evaluator 'config:No-Scores', whose name is the no-scores alarm's",
      {
        evaluators: { 'No-Scores': CODE_CHECK },
        onlineEvaluations: {
          e: {
            ...NO_SCORES_ON,
            evaluators: ['config:No-Scores'],
            scoreAlarms: { 'config:No-Scores': { threshold: 0.5 } },
          },
        },
        alarmSettings: ALARMS,
      },
      /scoreAlarms 'config:No-Scores' and Online evaluation 'e' noScoresAlarm would both create the alarm name 'evaluation-score-e-no-scores'/,
    ],
    [
      'a fractional no-scores window',
      {
        onlineEvaluations: { e: { ...NO_SCORES_ON, noScoresAlarm: { windowHours: 1.5 } } },
        alarmSettings: ALARMS,
      },
      /windowHours must be a whole number from 1 to 168/,
    ],
    [
      'a no-scores alarm on only categorical evaluators',
      {
        evaluators: {
          cat: {
            ...JUDGE,
            llmAsAJudge: { ...JUDGE_LLM, ratingScale: { categorical: [{ label: 'a', definition: 'b' }] } },
          },
        },
        onlineEvaluations: { e: { ...NO_SCORES_ON, evaluators: ['config:cat'] } },
        alarmSettings: ALARMS,
      },
      /every evaluator is categorical/,
    ],
    [
      'evaluator names differing only by - and _',
      { evaluators: { a_b: CODE_CHECK, 'a-b': CODE_CHECK } },
      /differ only in case or by - and _/,
    ],
    [
      "evaluator names 'a-b' and 'ab', whose CloudFormation export names collide",
      { evaluators: { 'a-b': CODE_CHECK, ab: CODE_CHECK } },
      /Evaluator names 'a-b' and 'ab' differ only in case or by -, so their CloudFormation export names, which drop -, can collide/,
    ],
    [
      "online evaluation names 'a-b' and 'ab', whose CloudFormation export names collide",
      { onlineEvaluations: { 'a-b': HARNESS_EVALUATION, ab: HARNESS_EVALUATION } },
      /Online evaluation names 'a-b' and 'ab' differ only in case or by -, so their CloudFormation export names, which drop -, can collide/,
    ],
    [
      "online evaluation names 'a_b' and 'a-b', whose AgentCore names can collide",
      { onlineEvaluations: { a_b: HARNESS_EVALUATION, 'a-b': HARNESS_EVALUATION } },
      /differ only in case or by - and _, so their deployed, SSM and AgentCore names can collide/,
    ],
    ...['id', 'arn', 'name'].map((output): [string, SynthProps, RegExp] => [
      `evaluators 'x' and 'x-${output}', whose construct ids collide`,
      { evaluators: { x: CODE_CHECK, [`x-${output}`]: CODE_CHECK } },
      new RegExp(
        `Evaluator 'x' and Evaluator 'x-${output}' would both create the construct id 'evaluator-x-${output}'`,
      ),
    ]),
    [
      'evaluator names differing only in case',
      { evaluators: { Judge: CODE_CHECK, judge: CODE_CHECK } },
      /differ only in case/,
    ],
    [
      'online evaluation names differing only in case',
      { onlineEvaluations: { Support: HARNESS_EVALUATION, support: HARNESS_EVALUATION } },
      /differ only in case/,
    ],
    [
      'a prototype key as a custom evaluator',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['config:constructor'] } } },
      /not in this module's evaluators/,
    ],
    [
      'a prototype key as a harness',
      { onlineEvaluations: { e: { ...HARNESS_EVALUATION, agent: { harness: 'config:constructor' } } } },
      /naming a harness in this module/,
    ],
    [
      'a negative numerical value',
      {
        evaluators: {
          j: {
            ...JUDGE,
            llmAsAJudge: { ...JUDGE_LLM, ratingScale: { numerical: [{ value: -1, label: 'a', definition: 'b' }] } },
          },
        },
      },
      /value must be a finite number of at least 0 \(got -1\)/,
    ],
    ...[Number.NaN, Number.POSITIVE_INFINITY].map((value): [string, SynthProps, RegExp] => [
      `a numerical value of ${value}`,
      {
        evaluators: {
          j: {
            ...JUDGE,
            llmAsAJudge: { ...JUDGE_LLM, ratingScale: { numerical: [{ value, label: 'a', definition: 'b' }] } },
          },
        },
      },
      new RegExp(String.raw`value must be a finite number of at least 0 \(got ${value}\)`),
    ]),
    [
      'a rating label over 100 characters',
      {
        evaluators: {
          j: {
            ...JUDGE,
            llmAsAJudge: {
              ...JUDGE_LLM,
              ratingScale: { categorical: [{ label: 'x'.repeat(101), definition: 'b' }] },
            },
          },
        },
      },
      /label must be 1 to 100 characters/,
    ],
    [
      'a non-Lambda ARN for a code evaluator',
      { evaluators: { c: { level: 'TRACE', codeBased: { lambda: 'arn:test-partition:s3:::bucket' } } } },
      /lambda must be a Lambda function ARN/,
    ],
    [
      'score alarms without alarmSettings',
      {
        onlineEvaluations: {
          e: { ...HARNESS_EVALUATION, scoreAlarms: { 'Builtin.Harmfulness': { threshold: 0.5 } } },
        },
      },
      /Online evaluations 'e' have alarms .* which require alarmSettings/,
    ],
    [
      'a default no-scores alarm without alarmSettings',
      { onlineEvaluations: { e: NO_SCORES_ON } },
      /no-scores alarm, which is on unless noScoresAlarm.enabled is false\), which require alarmSettings/,
    ],
    [
      'a numerical scale beside an empty categorical one',
      {
        evaluators: {
          j: {
            ...JUDGE,
            llmAsAJudge: {
              ...JUDGE_LLM,
              ratingScale: { numerical: [{ value: 1, label: 'a', definition: 'b' }], categorical: [] },
            },
          },
        },
      },
      /exactly one of numerical or categorical/,
    ],
    [
      'an alarm period CloudWatch refuses',
      { onlineEvaluations: { e: NO_SCORES_ON }, alarmSettings: { ...ALARMS, periodSeconds: 45 } },
      /alarmSettings.periodSeconds must be 1, 5, 10, 30, or a multiple of 60 seconds/,
    ],
    [
      'more alarm datapoints than evaluation periods',
      {
        onlineEvaluations: { e: NO_SCORES_ON },
        alarmSettings: { ...ALARMS, evaluationPeriods: 2, datapointsToAlarm: 5 },
      },
      /alarmSettings.datapointsToAlarm/,
    ],
    [
      'an alarm evaluation range CloudWatch refuses',
      { onlineEvaluations: { e: NO_SCORES_ON }, alarmSettings: { ...ALARMS, evaluationPeriods: 500 } },
      /must not exceed/,
    ],
  ];
  test.each(cases)('%s', (_label, props, message) => {
    expect(() => synth(props)).toThrow(message);
  });

  // The test stack is in account test-account and region test-region, whose partition is test-partition.
  describe('a code evaluator lambda outside the stack', () => {
    const OWN = 'arn:test-partition:lambda:test-region:test-account:function';
    const NOT_OWN = /codeBased.lambda must be a Lambda function ARN in this stack's partition, region and account/;
    // Values only known at deploy: a function's Arn attribute and an SSM parameter as a dynamic reference.
    const FUNCTION_ARN = Fn.getAtt('PiiCheckFunction', 'Arn').toString();
    const SSM_REFERENCE = '{{resolve:ssm:/test/shared/fn/arn}}';
    // Each case is constructed and then synthesized, since a token is checked again once resolved. The
    // foreign partition is a real one, so that it has a valid shape and only the comparison rejects it.
    test.each([
      ['every function in every account and region', 'arn:test-partition:lambda:*:*:function:*'],
      ['every function in this account', `${OWN}:*`],
      ['a function name pattern', `${OWN}:pii-*`],
      ['every version of a function', `${OWN}:pii-check:*`],
      ['a qualifier with a $ in it', `${OWN}:pii-check:live$`],
      ['a function name over 64 characters', `${OWN}:${'f'.repeat(65)}`],
      ['a function in another account', 'arn:test-partition:lambda:test-region:222222222222:function:pii-check'],
      ['a function in another region', 'arn:test-partition:lambda:test-region-2:test-account:function:pii-check'],
      ['a function in another partition', 'arn:aws-cn:lambda:test-region:test-account:function:pii-check'],
      [
        'a wildcard built on the stack pseudo parameters',
        `arn:${Aws.PARTITION}:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:*`,
      ],
      [
        'a wildcard beside a token account',
        `arn:test-partition:lambda:test-region:${Aws.ACCOUNT_ID}*:function:pii-check`,
      ],
      ['a wildcard beside a token function name', `${OWN}:${Fn.getAtt('PiiCheckFunction', 'Name')}*`],
      ['a wildcard beside a dynamic reference', `${OWN}:*${SSM_REFERENCE}`],
      ['a wildcard qualifier on a dynamic reference', `${SSM_REFERENCE}:*`],
      ['a malformed qualifier on a dynamic reference', `${SSM_REFERENCE}:live$`],
      ['a dynamic reference that is not an SSM parameter', `${OWN}:{{resolve:a:*}}`],
      [
        'a dynamic reference standing in for an account',
        'arn:test-partition:lambda:test-region:{{resolve:x:222222222222}}:function:f',
      ],
      ['an empty dynamic reference', '{{resolve:}}'],
      ['a lookup placeholder holding a wildcard ARN', 'dummy-value-for-arn:test-partition:lambda:*:*:function:*'],
      ['an empty lookup placeholder', 'dummy-value-for-'],
      ['a lookup placeholder after a wildcard', `${OWN}:*dummy-value-for-x`],
      [
        'a wildcard in a Fn::Sub template',
        Fn.sub('arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:*'),
      ],
      [
        'another account in a Fn::Sub template',
        Fn.sub('arn:${AWS::Partition}:lambda:${AWS::Region}:222222222222:function:f'),
      ],
      [
        'another account in a Fn::Sub template with variables',
        Fn.sub('arn:${Partition}:lambda:test-region:222222222222:function:f', { Partition: Aws.PARTITION }),
      ],
      [
        'a wildcard in a Fn::Join',
        Fn.join('', ['arn:test-partition:lambda:test-region:', Aws.ACCOUNT_ID, ':function:*']),
      ],
      [
        'another region in a Fn::Join',
        Fn.join('', ['arn:test-partition:lambda:test-region-2:', Aws.ACCOUNT_ID, ':function:pii-check']),
      ],
      [
        'a token mark in a Fn::Join',
        Fn.join('', ['arn:test-partition:lambda:test-region:222222222222\u0000:function:', FUNCTION_ARN]),
      ],
      ['a wildcard in a Fn::If branch', Fn.conditionIf('UseShared', `${OWN}:*`, `${OWN}:pii-check`).toString()],
      ['a wildcard in a nested Fn::Join', Fn.join('', [`${OWN}:`, Fn.join('-', ['pii', '*'])])],
      ['a wildcard produced lazily', Lazy.string({ produce: () => 'arn:test-partition:lambda:*:*:function:*' })],
      [
        'a token mark produced lazily',
        Lazy.string({ produce: () => 'arn:test-partition:lambda:test-region:222222222222\u0000:function:pii-check' }),
      ],
      ['a Lazy value that produces nothing', Lazy.string({ produce: () => undefined })],
      ['a forged token mark', 'arn:test-partition:lambda:test-region:222222222222\u0000:function:pii-check'],
      ['a token mark alone', '\u0000'],
    ])('rejects %s', (_label, lambda) => {
      expect(() => synthAndValidate(codeCheckOn(lambda))).toThrow(NOT_OWN);
    });

    test.each([
      ['a function in this stack', `${OWN}:pii-check`],
      ['a function version', `${OWN}:pii-check:3`],
      ['a function alias', `${OWN}:pii-check:live`],
      ['the $LATEST version', `${OWN}:pii-check:$LATEST`],
      [
        'an ARN built on the stack pseudo parameters',
        `arn:${Aws.PARTITION}:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:pii-check`,
      ],
      [
        'an ARN joined with colons',
        Fn.join(':', ['arn', 'test-partition', 'lambda', 'test-region', Aws.ACCOUNT_ID, 'function', 'pii-check']),
      ],
      [
        'an ARN in a Fn::Sub template',
        Fn.sub('arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:f'),
      ],
      ['a Fn::If between two functions', Fn.conditionIf('UseShared', `${OWN}:shared`, `${OWN}:pii-check`).toString()],
      ['a function Arn attribute', FUNCTION_ARN],
      ['a function Arn attribute with an alias', `${FUNCTION_ARN}:live`],
      ['a function Arn attribute with $LATEST', `${FUNCTION_ARN}:$LATEST`],
      ['an SSM dynamic reference', SSM_REFERENCE],
      ['an SSM dynamic reference with a version', '{{resolve:ssm:/test/shared/fn/arn:3}}'],
      ['an SSM dynamic reference with an alias', `${SSM_REFERENCE}:live`],
      [
        'an SSM dynamic reference inside a join',
        Fn.join('', [
          `arn:${Aws.PARTITION}:lambda:test-region:test-account:function:`,
          '{{resolve:ssm:/test/fn/name}}',
        ]),
      ],
      [
        'SSM dynamic references for the region and account',
        'arn:test-partition:lambda:{{resolve:ssm:/test/region}}:{{resolve:ssm:/test/account}}:function:pii-check',
      ],
      ['an SSM lookup placeholder before the lookup runs', 'dummy-value-for-/test/shared/fn/arn'],
    ])('accepts %s', (_label, lambda) => {
      expect(() => synthAndValidate(codeCheckOn(lambda))).not.toThrow();
    });

    // A value only known at deploy is granted as configured, with conditions that keep the grant inside
    // this stack's own account and region whatever the value resolves to.
    describe('the invoke grant on a value only known at deploy', () => {
      const grantStatement = (lambda: string): { Resource: unknown; Condition: unknown } => {
        const template = Template.fromStack(
          synth({
            ...codeCheckOn(lambda),
            onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['config:c'] } },
          }),
        );
        const policy = Object.values(template.findResources('AWS::IAM::ManagedPolicy'))[0];
        const statements = policy.Properties.PolicyDocument.Statement as {
          Sid: string;
          Resource: unknown;
          Condition: unknown;
        }[];
        const statement = statements.find(entry => entry.Sid === 'CodeEvaluatorInvocation');
        expect(statement).toBeDefined();
        return { Resource: statement?.Resource, Condition: statement?.Condition };
      };
      const OWN_ACCOUNT_AND_REGION = {
        StringEquals: { 'aws:ResourceAccount': 'test-account', 'aws:RequestedRegion': 'test-region' },
      };

      test('grants the ARN as configured, not a rewrite of it', () => {
        expect(grantStatement(SSM_REFERENCE).Resource).toEqual([SSM_REFERENCE, `${SSM_REFERENCE}:*`]);
      });
      test.each([
        ['an SSM dynamic reference', SSM_REFERENCE],
        ['an SSM dynamic reference with a version', '{{resolve:ssm:/test/shared/fn/arn:3}}'],
        ['an SSM dynamic reference with an alias', `${SSM_REFERENCE}:live`],
        ['a function Arn attribute', FUNCTION_ARN],
        ['a literal ARN in this stack', `${OWN}:pii-check`],
        ['a CloudFormation parameter, as the app passes an ssm: value', Fn.ref('LambdaArnParameter')],
      ])("bounds %s to this stack's own account and region", (_label, lambda) => {
        expect(grantStatement(lambda).Condition).toEqual(OWN_ACCOUNT_AND_REGION);
      });
      test('bounds the grant to the pseudo parameters in a stack with no account or region', () => {
        const template = Template.fromStack(
          synth(
            {
              ...codeCheckOn(SSM_REFERENCE),
              onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['config:c'] } },
            },
            app => new Stack(app, 'agnostic'),
          ),
        );
        const policy = Object.values(template.findResources('AWS::IAM::ManagedPolicy'))[0];
        const statements = policy.Properties.PolicyDocument.Statement as { Sid: string; Condition: unknown }[];
        expect(statements.find(entry => entry.Sid === 'CodeEvaluatorInvocation')?.Condition).toEqual({
          StringEquals: {
            'aws:ResourceAccount': { Ref: 'AWS::AccountId' },
            'aws:RequestedRegion': { Ref: 'AWS::Region' },
          },
        });
      });
      test('grants one function once, however many evaluators reference it', () => {
        const template = Template.fromStack(
          synth({
            evaluators: {
              a: { level: 'TRACE', codeBased: { lambda: SSM_REFERENCE } },
              b: { level: 'TRACE', codeBased: { lambda: SSM_REFERENCE } },
            },
            onlineEvaluations: { e: { ...HARNESS_EVALUATION, evaluators: ['config:a', 'config:b'] } },
          }),
        );
        const policy = Object.values(template.findResources('AWS::IAM::ManagedPolicy'))[0];
        const statements = policy.Properties.PolicyDocument.Statement as { Sid: string; Resource: unknown[] }[];
        expect(statements.find(entry => entry.Sid === 'CodeEvaluatorInvocation')?.Resource).toHaveLength(2);
      });
    });

    // The check reads a token again once it is final, at synth, so a Lazy value is checked as deployed.
    test('checks a Lazy value as it is at synth, not as it was when constructed', () => {
      let target = `${OWN}:pii-check`;
      const stack = synth(codeCheckOn(Lazy.uncachedString({ produce: () => target })));
      target = 'arn:test-partition:lambda:*:*:function:*';
      expect(() => Template.fromStack(stack)).toThrow(NOT_OWN);
    });
    // Without partition literals, the stack's partition is a token, so it is read from its region.
    test('rejects another partition when the partition is read from the region', () => {
      const noPartitionLiterals = (): Stack =>
        new Stack(new App({ context: { '@aws-cdk/core:enablePartitionLiterals': false } }), 'regional', {
          env: { account: 'test-account', region: 'test-region' },
        });
      expect(() =>
        synth(codeCheckOn('arn:aws-cn:lambda:test-region:test-account:function:pii-check'), noPartitionLiterals),
      ).toThrow(NOT_OWN);
      expect(() => synth(codeCheckOn(`${OWN}:pii-check`), noPartitionLiterals)).not.toThrow();
    });

    // With no account or region on the stack, a literal ARN cannot be compared, so only its shape is
    // checked; the values below are placeholders with a valid shape, and aws a real partition name.
    const agnostic = (app: MdaaTestApp): Stack => new Stack(app, 'agnostic');
    const AGNOSTIC_PREFIX = `arn:${Aws.PARTITION}:lambda`;
    test.each([
      ['a well-formed ARN', `${AGNOSTIC_PREFIX}:test-region-1:222222222222:function:pii-check`],
      ['a literal partition', 'arn:aws:lambda:test-region-1:222222222222:function:pii-check'],
      [
        'an ARN from config placeholders and an SSM account',
        `arn:${Aws.PARTITION}:lambda:${Aws.REGION}:{{resolve:ssm:/test/account}}:function:pii-check`,
      ],
    ])('accepts %s in a stack with no account or region', (_label, lambda) => {
      expect(() => synthAndValidate(codeCheckOn(lambda), agnostic)).not.toThrow();
    });
    test.each([
      ['a wildcard account', `${AGNOSTIC_PREFIX}:test-region-1:*:function:pii-check`],
      ['a wildcard region', `${AGNOSTIC_PREFIX}:*:222222222222:function:pii-check`],
      ['a wildcard partition', 'arn:*:lambda:test-region-1:222222222222:function:pii-check'],
      ['a wildcard function', `${AGNOSTIC_PREFIX}:test-region-1:222222222222:function:*`],
      ['a malformed account', `${AGNOSTIC_PREFIX}:test-region-1:test-account:function:pii-check`],
      ['a malformed region', `${AGNOSTIC_PREFIX}:testing-region-1:222222222222:function:pii-check`],
    ])('rejects %s in a stack with no account or region', (_label, lambda) => {
      expect(() => synthAndValidate(codeCheckOn(lambda), agnostic)).toThrow(NOT_OWN);
    });
  });

  test.each([
    [
      "evaluator names 'pii_check' and 'piicheck', which collide in no name",
      { pii_check: CODE_CHECK, piicheck: CODE_CHECK },
    ],
    ["evaluator names 'a_b' and 'ab', which collide in no name", { a_b: CODE_CHECK, ab: CODE_CHECK }],
  ])('accepts %s', (_label, evaluators) => {
    expect(() => synth({ evaluators })).not.toThrow();
  });

  test('a config with nothing in it creates nothing and throws nothing', () => {
    expect(() => synth({})).not.toThrow();
  });
});
