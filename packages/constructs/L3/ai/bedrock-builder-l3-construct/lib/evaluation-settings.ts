/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  alarmedOnlineEvaluations,
  BedrockAgentcoreEvaluationL3Construct,
  DEFAULT_EVALUATION_ALARM_DATAPOINTS,
  DEFAULT_EVALUATION_ALARM_EVALUATION_PERIODS,
  DEFAULT_EVALUATION_ALARM_PERIOD_SECONDS,
  EVALUATION_SERVICE_PRINCIPAL,
  EvaluatedHarnessRuntime,
  EvaluationAlarmSettings,
  EvaluationAlarmsProps,
  evaluationAlarmNamePattern,
  EvaluatorProps,
  isOwnLambdaFunctionArnOrToken,
  NamedEvaluatorProps,
  NamedOnlineEvaluationProps,
} from '@aws-mdaa/bedrock-agentcore-evaluation-l3-construct';
import {
  addAlarmNotificationWarnings,
  AlarmNotificationProps,
  resolveAlarmNotificationTopic,
  validateAlarmEvaluationRange,
  validateAlarmNotificationTarget,
  validateAlarmPeriodSeconds,
  validateDatapointsToAlarm,
} from '@aws-mdaa/cloudwatch-constructs';
import { MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { Annotations, Stack } from 'aws-cdk-lib';
import { Effect, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { IKey } from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

const CONFIG_PATH_ALARMS = 'evaluationAlarms';
const CONFIG_REF_PREFIX = 'config:';
const GENERATED_FUNCTION_PREFIX = 'generated-function:';

/** What {@link createEvaluations} needs from the builder module besides its own props. */
export interface EvaluationsContext extends MdaaL3ConstructProps {
  /** The module's custom evaluators, by config name, with their `generated-function:` references unresolved. */
  readonly evaluators?: NamedEvaluatorProps;
  /** The module's online evaluations, by config name. */
  readonly onlineEvaluations?: NamedOnlineEvaluationProps;
  /** The module-level notification target for every evaluation alarm, and the score alarms' timing. */
  readonly evaluationAlarms?: EvaluationAlarmsProps;
  /** The module key, which encrypts LLM-judge evaluators and a created notification topic. */
  readonly kmsKey: IKey;
  /** Set when the module key is imported rather than created. */
  readonly kmsKeyArn?: string;
  /** The module's harnesses, by config name. */
  readonly harnesses: { readonly [harnessName: string]: EvaluatedHarnessRuntime };
  /** Resolves a `generated-function:<name>` reference to the function ARN; passes other values through. */
  readonly resolveLambdaRef: (value: string, context: string) => string;
}

/** Own-property lookup in a config map, so keys such as `constructor` never match a prototype member. */
function ownEntry<T>(map: { readonly [key: string]: T } | undefined, key: string): T | undefined {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function isJudge(evaluator: EvaluatorProps | undefined): boolean {
  return evaluator !== undefined && 'llmAsAJudge' in evaluator && evaluator.llmAsAJudge !== undefined;
}

/**
 * Checks that the `evaluationAlarms` block and the online evaluations' alarms come together: alarms
 * need the block's notification target, and a block no alarm uses would create a topic nothing
 * publishes to.
 */
function validateEvaluationAlarmsPairing(context: EvaluationsContext): void {
  const alarmed = alarmedOnlineEvaluations(context.onlineEvaluations).map(name => `'${name}'`);
  if (!context.evaluationAlarms && alarmed.length > 0) {
    throw new Error(
      `Online evaluations ${alarmed.join(', ')} have alarms (scoreAlarms, or the no-scores alarm, which is on unless ` +
        `noScoresAlarm.enabled is false), which require the module-level ${CONFIG_PATH_ALARMS} block to set the ` +
        'notification target.',
    );
  }
  if (context.evaluationAlarms && alarmed.length === 0) {
    throw new Error(
      `${CONFIG_PATH_ALARMS} is set, but no online evaluation has an alarm, so none would publish to it.`,
    );
  }
}

/**
 * The module's evaluators with each code-based evaluator's `generated-function:<name>` reference
 * resolved to the function ARN, which is all the evaluation construct accepts. Any other value must be a
 * function ARN in this stack's partition, region and account, with no wildcard.
 */
function resolveEvaluatorLambdaRefs(scope: Construct, context: EvaluationsContext): NamedEvaluatorProps | undefined {
  if (!context.evaluators) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(context.evaluators).map(([name, evaluator]) => {
      if (!('codeBased' in evaluator) || evaluator.codeBased === undefined) {
        return [name, evaluator];
      }
      const lambda = evaluator.codeBased.lambda?.trim();
      if (!lambda || (!lambda.startsWith(GENERATED_FUNCTION_PREFIX) && !isOwnLambdaFunctionArnOrToken(scope, lambda))) {
        throw new Error(
          `Evaluator '${name}' codeBased.lambda must be generated-function:<name> or a Lambda function ARN in this ` +
            `stack's partition, region and account, with no wildcard (got '${evaluator.codeBased.lambda}').`,
        );
      }
      const lambdaArn = context.resolveLambdaRef(lambda, `Evaluator '${name}' codeBased.lambda`);
      return [name, { ...evaluator, codeBased: { ...evaluator.codeBased, lambda: lambdaArn } }];
    }),
  );
}

/**
 * Lets AgentCore Evaluations decrypt the judge instructions it encrypted with the module key, which it
 * does as its own service principal during online evaluation. An imported key's policy cannot be
 * changed here, so its owner must add the grant; the module warns instead.
 */
function grantEvaluatorKeyUse(scope: Construct, context: EvaluationsContext): void {
  const hasJudge = Object.values(context.evaluators ?? {}).some(isJudge);
  if (!hasJudge) {
    return;
  }
  if (context.kmsKeyArn) {
    Annotations.of(scope).addWarningV2(
      '@aws-mdaa/bedrock-builder:evaluatorImportedKey',
      'LLM-judge evaluators are encrypted with the imported kmsKeyArn, whose policy MDAA cannot change. The key ' +
        `policy must allow ${EVALUATION_SERVICE_PRINCIPAL} kms:Decrypt (scoped by aws:SourceAccount and an aws:SourceArn ` +
        'of evaluator/*) and the deploying role kms:GenerateDataKey, kms:Decrypt and kms:DescribeKey through ' +
        'bedrock-agentcore, or online evaluation fails.',
    );
    return;
  }
  const isJudgeRef = (ref: string): boolean =>
    ref.startsWith(CONFIG_REF_PREFIX) && isJudge(ownEntry(context.evaluators, ref.substring(CONFIG_REF_PREFIX.length)));
  // The service decrypts as itself only for online evaluation; on demand it uses the caller's credentials.
  // Read before the evaluation construct validates the config, so a missing list is tolerated here.
  const judgeRunsOnline = Object.values(context.onlineEvaluations ?? {}).some(evaluation =>
    (evaluation.evaluators ?? []).some(isJudgeRef),
  );
  if (!judgeRunsOnline) {
    return;
  }
  const stack = Stack.of(scope);
  context.kmsKey.addToResourcePolicy(
    new PolicyStatement({
      sid: 'AllowAgentCoreEvaluationsDecrypt',
      effect: Effect.ALLOW,
      actions: ['kms:Decrypt'],
      principals: [new ServicePrincipal(EVALUATION_SERVICE_PRINCIPAL)],
      resources: ['*'],
      conditions: {
        StringEquals: { 'aws:SourceAccount': stack.account },
        ArnLike: {
          'aws:SourceArn': `arn:${stack.partition}:bedrock-agentcore:${stack.region}:${stack.account}:evaluator/*`,
        },
      },
    }),
  );
}

/**
 * Validates the `evaluationAlarms` block and resolves the topic every evaluation alarm notifies, creating
 * it (under the `evaluation-alarms` scope) when asked to.
 */
function resolveEvaluationAlarmSettings(
  scope: Construct,
  context: EvaluationsContext,
): EvaluationAlarmSettings | undefined {
  const alarms = context.evaluationAlarms;
  if (!alarms) {
    return undefined;
  }
  const target: AlarmNotificationProps = alarms;
  validateAlarmNotificationTarget(target, CONFIG_PATH_ALARMS);
  if (target.createNotificationTopic && context.kmsKeyArn) {
    throw new Error(
      `${CONFIG_PATH_ALARMS}.createNotificationTopic cannot be used with kmsKeyArn: MDAA cannot grant CloudWatch use of ` +
        `an imported key, so the topic would never receive a notification. Set ${CONFIG_PATH_ALARMS}.notificationTopicArn instead.`,
    );
  }
  const periodSeconds = alarms.periodSeconds ?? DEFAULT_EVALUATION_ALARM_PERIOD_SECONDS;
  const evaluationPeriods = alarms.evaluationPeriods ?? DEFAULT_EVALUATION_ALARM_EVALUATION_PERIODS;
  const datapointsToAlarm = alarms.datapointsToAlarm ?? DEFAULT_EVALUATION_ALARM_DATAPOINTS;
  const propNames = {
    period: `${CONFIG_PATH_ALARMS}.periodSeconds`,
    evaluationPeriods: `${CONFIG_PATH_ALARMS}.evaluationPeriods`,
    datapointsToAlarm: `${CONFIG_PATH_ALARMS}.datapointsToAlarm`,
  };
  validateAlarmPeriodSeconds(periodSeconds, propNames.period);
  validateAlarmEvaluationRange({ periodSeconds, evaluationPeriods }, propNames);
  validateDatapointsToAlarm({ evaluationPeriods, datapointsToAlarm }, propNames);
  addAlarmNotificationWarnings(scope, {
    ...target,
    configPath: CONFIG_PATH_ALARMS,
    warningIdPrefix: '@aws-mdaa/bedrock-builder',
  });

  const alarmNamePattern = evaluationAlarmNamePattern(context.naming);
  const { topicArn } = resolveAlarmNotificationTopic(new Construct(scope, 'evaluation-alarms'), {
    naming: context.naming,
    notificationTopicArn: target.notificationTopicArn,
    createNotificationTopic: target.createNotificationTopic,
    notificationEmails: target.notificationEmails,
    topicName: 'evaluation-alarms',
    masterKey: context.kmsKey,
    alarmNamePattern,
    configPath: CONFIG_PATH_ALARMS,
    // The guardrail alarm topic can sit on the same module key, and a key policy should not repeat a Sid.
    keyStatementId: 'AllowCloudWatchEvaluationAlarmsToUseKey',
  });
  return {
    alarmTopicArn: topicArn,
    periodSeconds,
    evaluationPeriods,
    datapointsToAlarm,
    alarmNamePattern: target.createNotificationTopic ? alarmNamePattern : undefined,
  };
}

/**
 * Wires the module's evaluation config into a {@link BedrockAgentcoreEvaluationL3Construct}: resolves
 * `generated-function:` references against the module's Lambda pool, grants AgentCore Evaluations use of
 * the module key, and resolves the alarm notification topic, which the module owns, as it does for the
 * guardrail alarms. The evaluation construct validates the rest and creates the evaluation resources.
 *
 * @param scope - The builder construct; the evaluation construct is added under it as `bedrock-evaluations`
 * @param context - The module props, key, harnesses and Lambda resolver
 * @throws Error for any invalid evaluation config
 */
export function createEvaluations(scope: Construct, context: EvaluationsContext): void {
  validateEvaluationAlarmsPairing(context);
  if (Object.keys(context.evaluators ?? {}).length === 0 && Object.keys(context.onlineEvaluations ?? {}).length === 0) {
    return;
  }
  const evaluators = resolveEvaluatorLambdaRefs(scope, context);
  // The key policy statements keep their order: the AgentCore decrypt grant, then the alarm topic's.
  grantEvaluatorKeyUse(scope, context);
  const alarmSettings = resolveEvaluationAlarmSettings(scope, context);
  new BedrockAgentcoreEvaluationL3Construct(scope, 'bedrock-evaluations', {
    naming: context.naming,
    roleHelper: context.roleHelper,
    crossAccountStacks: context.crossAccountStacks,
    tags: context.tags,
    kmsKey: context.kmsKey,
    harnesses: context.harnesses,
    evaluators,
    onlineEvaluations: context.onlineEvaluations,
    alarmSettings,
  });
}
