/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import Ajv, { ValidateFunction } from 'ajv';
import * as configSchema from '../lib/config-schema.json';

// Validates the evaluation config against the generated module schema, as MdaaAppConfigParser does
// before synth. Each exclusive pair (judge or code-based evaluator, numerical or categorical rating
// scale, harness or runtime agent) must set exactly one branch; the construct rejects the same configs
// again at synth.
describe('Bedrock Builder Evaluation Config Schema', () => {
  let validate: ValidateFunction;
  beforeAll(() => {
    validate = new Ajv({ allErrors: true }).compile(configSchema);
  });

  const NUMERICAL = [{ value: 1, label: 'Pass', definition: 'The answer is grounded.' }];
  const CATEGORICAL = [{ label: 'Grounded', definition: 'The answer is grounded.' }];
  const judge = (ratingScale: object) => ({
    modelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
    instructions: 'Is the answer grounded? {context} {assistant_turn}',
    ratingScale,
  });
  const JUDGE = judge({ numerical: NUMERICAL });
  const CODE = { lambda: 'generated-function:pii-check' };
  const RUNTIME = { id: 'my_agent-AbCdEf1234' };

  const configWith = (evaluator: object, agent: object = { harness: 'config:support' }) => ({
    dataAdminRoles: [{ name: 'Admin' }],
    evaluators: { check: { level: 'TRACE', ...evaluator } },
    onlineEvaluations: {
      support: { agent, samplingPercentage: 10, evaluators: ['config:check'], noScoresAlarm: { enabled: false } },
    },
  });

  test.each([
    ['an LLM judge with a numerical scale', configWith({ llmAsAJudge: JUDGE })],
    ['an LLM judge with a categorical scale', configWith({ llmAsAJudge: judge({ categorical: CATEGORICAL }) })],
    ['a code-based evaluator', configWith({ codeBased: CODE })],
    ['a runtime agent', configWith({ codeBased: CODE }, { runtime: RUNTIME })],
  ])('accepts %s', (_, config) => {
    expect(validate(config)).toBe(true);
  });

  const EVALUATOR = '/evaluators/check';
  const RATING_SCALE = '/evaluators/check/llmAsAJudge/ratingScale';
  const AGENT = '/onlineEvaluations/support/agent';
  test.each([
    [
      'an evaluator with both llmAsAJudge and codeBased',
      configWith({ llmAsAJudge: JUDGE, codeBased: CODE }),
      EVALUATOR,
    ],
    ['an evaluator with neither llmAsAJudge nor codeBased', configWith({}), EVALUATOR],
    [
      'a rating scale with both numerical and categorical',
      configWith({ llmAsAJudge: judge({ numerical: NUMERICAL, categorical: CATEGORICAL }) }),
      RATING_SCALE,
    ],
    ['a rating scale with neither numerical nor categorical', configWith({ llmAsAJudge: judge({}) }), RATING_SCALE],
    [
      'a rating scale with an empty numerical list',
      configWith({ llmAsAJudge: judge({ numerical: [] }) }),
      RATING_SCALE,
    ],
    [
      'a rating scale with an empty categorical list',
      configWith({ llmAsAJudge: judge({ categorical: [] }) }),
      RATING_SCALE,
    ],
    [
      'an agent with both harness and runtime',
      configWith({ codeBased: CODE }, { harness: 'config:support', runtime: RUNTIME }),
      AGENT,
    ],
    ['an agent with neither harness nor runtime', configWith({ codeBased: CODE }, {}), AGENT],
    // The construct rejects these at synth too; the schema must agree, so SCHEMA.md does.
    [
      'a numerical rating value below 0',
      configWith({ llmAsAJudge: judge({ numerical: [{ ...NUMERICAL[0], value: -1 }] }) }),
      `${RATING_SCALE}/numerical/0/value`,
    ],
    [
      'an empty numerical rating label',
      configWith({ llmAsAJudge: judge({ numerical: [{ ...NUMERICAL[0], label: '' }] }) }),
      `${RATING_SCALE}/numerical/0/label`,
    ],
    [
      'a numerical rating label over 100 characters',
      configWith({ llmAsAJudge: judge({ numerical: [{ ...NUMERICAL[0], label: 'x'.repeat(101) }] }) }),
      `${RATING_SCALE}/numerical/0/label`,
    ],
    [
      'an empty categorical rating label',
      configWith({ llmAsAJudge: judge({ categorical: [{ ...CATEGORICAL[0], label: '' }] }) }),
      `${RATING_SCALE}/categorical/0/label`,
    ],
    [
      'a categorical rating label over 100 characters',
      configWith({ llmAsAJudge: judge({ categorical: [{ ...CATEGORICAL[0], label: 'x'.repeat(101) }] }) }),
      `${RATING_SCALE}/categorical/0/label`,
    ],
    [
      'a runtime endpoint that is not an AgentCore name',
      configWith({ codeBased: CODE }, { runtime: { ...RUNTIME, endpoint: 'prod-1' } }),
      `${AGENT}/runtime/endpoint`,
    ],
    ...[
      ['no online evaluation evaluators', []],
      ['more than 25 online evaluation evaluators', Array.from({ length: 26 }, (_, i) => `Builtin.E${i}`)],
      ['a repeated online evaluation evaluator', ['config:check', 'config:check']],
    ].map(([label, evaluators]): [string, object, string] => [
      label as string,
      {
        ...configWith({ codeBased: CODE }),
        onlineEvaluations: {
          support: {
            agent: { harness: 'config:support' },
            samplingPercentage: 10,
            evaluators,
            noScoresAlarm: { enabled: false },
          },
        },
      },
      '/onlineEvaluations/support/evaluators',
    ]),
    [
      'a code-based evaluator description over 200 characters',
      configWith({ codeBased: CODE, description: 'x'.repeat(201) }),
      `${EVALUATOR}/description`,
    ],
    [
      'an empty code-based evaluator description',
      configWith({ codeBased: CODE, description: '' }),
      `${EVALUATOR}/description`,
    ],
    [
      'a judge evaluator description over 200 characters',
      configWith({ llmAsAJudge: JUDGE, description: 'x'.repeat(201) }),
      `${EVALUATOR}/description`,
    ],
    [
      'an online evaluation description over 200 characters',
      {
        ...configWith({ codeBased: CODE }),
        onlineEvaluations: {
          support: {
            agent: { harness: 'config:support' },
            samplingPercentage: 10,
            evaluators: ['config:check'],
            noScoresAlarm: { enabled: false },
            description: 'x'.repeat(201),
          },
        },
      },
      '/onlineEvaluations/support/description',
    ],
    [
      'an empty online evaluation description',
      {
        ...configWith({ codeBased: CODE }),
        onlineEvaluations: {
          support: {
            agent: { harness: 'config:support' },
            samplingPercentage: 10,
            evaluators: ['config:check'],
            noScoresAlarm: { enabled: false },
            description: '',
          },
        },
      },
      '/onlineEvaluations/support/description',
    ],
  ])('rejects %s', (_, config, instancePath) => {
    expect(validate(config)).toBe(false);
    expect(validate.errors?.map(error => error.instancePath)).toContain(instancePath);
  });
});
