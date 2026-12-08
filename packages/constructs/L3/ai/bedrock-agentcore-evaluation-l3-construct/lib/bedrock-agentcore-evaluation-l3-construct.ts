/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'node:crypto';
import { inferenceProfileFoundationModelArns, resolveModelArn } from '@aws-mdaa/ai-helper';
import {
  ALARM_MAX_EVALUATION_RANGE_SECONDS,
  ALARM_MAX_WARM_UP_MINUTES,
  MdaaAlarm,
  MetricDataQueryProps,
  validateAlarmEvaluationRange,
  validateAlarmNameMatchesPattern,
  validateAlarmPeriodSeconds,
  validateDatapointsToAlarm,
} from '@aws-mdaa/cloudwatch-constructs';
import { MdaaNagSuppressions, MdaaParamAndOutput, MdaaStringParameter } from '@aws-mdaa/construct';
import { MdaaManagedPolicy, MdaaRole } from '@aws-mdaa/iam-constructs';
import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { IMdaaResourceNaming, MdaaResourceType } from '@aws-mdaa/naming';
import {
  Annotations,
  aws_bedrockagentcore as bedrockagentcore,
  Fn,
  Stack,
  StringConcat,
  Token,
  Tokenization,
} from 'aws-cdk-lib';
import { Effect, PolicyDocument, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { IKey } from 'aws-cdk-lib/aws-kms';
import { RegionInfo } from 'aws-cdk-lib/region-info';
import { Construct } from 'constructs';
import {
  EvaluationScoreAlarmProps,
  EvaluatorCategoricalRatingProps,
  EvaluatorCodeBasedProps,
  EvaluatorCommonProps,
  EvaluatorLlmAsAJudgeProps,
  EvaluatorNumericalRatingProps,
  NamedEvaluatorProps,
  NamedOnlineEvaluationProps,
  OnlineEvaluationProps,
  OnlineEvaluationRuntimeProps,
} from './evaluation-config';

// The config types make each exclusive pair a union of closed variants, so the published schema accepts
// exactly one branch. TypeScript does not: it accepts an object literal that sets both branches, and a
// cast or a config that skipped the schema can set neither. The construct reads the props through these
// widened views, so its synth-time checks still reject both and neither.
interface RatingScaleFields {
  readonly numerical?: EvaluatorNumericalRatingProps[];
  readonly categorical?: EvaluatorCategoricalRatingProps[];
}
interface JudgeFields extends Omit<EvaluatorLlmAsAJudgeProps, 'ratingScale'> {
  readonly ratingScale: RatingScaleFields;
}
interface EvaluatorFields extends EvaluatorCommonProps {
  readonly llmAsAJudge?: JudgeFields;
  readonly codeBased?: EvaluatorCodeBasedProps;
}
interface NamedEvaluatorFields {
  readonly [evaluatorName: string]: EvaluatorFields;
}
interface AgentFields {
  readonly harness?: string;
  readonly runtime?: OnlineEvaluationRuntimeProps;
}

/** Namespace AgentCore Evaluations publishes score metrics under when no custom namespace is set. */
export const EVALUATION_METRIC_NAMESPACE = 'Bedrock-AgentCore/Evaluations';

/**
 * Metric dimension carrying the evaluated agent's OpenTelemetry `service.name`, which AWS does not
 * document. If the service publishes a different dimension set, the alarms receive no datapoints: a
 * score alarm, treating missing data as not breaching, stays OK forever, and the no-scores alarm stays
 * in ALARM. The alarms leave out the service's `onlineEvaluationConfigId` dimension (see the module
 * README, Shared metrics).
 */
export const EVALUATION_METRIC_SERVICE_DIMENSION = 'service.name';

/** Service principal AgentCore Evaluations assumes the execution role and decrypts evaluators as. */
export const EVALUATION_SERVICE_PRINCIPAL = 'bedrock-agentcore.amazonaws.com';

/**
 * Name prefix of every evaluation alarm, the score alarms and the no-scores alarms. The created
 * notification topic's CloudWatch grants are scoped to `<prefix>-*`, so the alarm names and this
 * prefix must stay in step.
 */
export const EVALUATION_ALARM_NAME_PREFIX = 'evaluation-score';

/** Name, after the naming prefix, of every online evaluation execution role. */
export const EVALUATION_ROLE_NAME_PREFIX = 'agentcore-evaluation';

/** Score alarm period, in seconds, for a composing module to default its alarm settings to. */
export const DEFAULT_EVALUATION_ALARM_PERIOD_SECONDS = 300;
/** Score alarm evaluation periods, for a composing module to default its alarm settings to. */
export const DEFAULT_EVALUATION_ALARM_EVALUATION_PERIODS = 7;
/** Score alarm datapoints to alarm, for a composing module to default its alarm settings to. */
export const DEFAULT_EVALUATION_ALARM_DATAPOINTS = 1;

/** Prefix of a reference to an entry in this construct's own maps, such as `config:<name>`. */
const CONFIG_REF_PREFIX = 'config:';
const DEFAULT_ENDPOINT = 'DEFAULT';
const MAX_EVALUATORS_PER_CONFIG = 25;
// A metric math alarm watches at most 10 metrics, all with the same period.
const MAX_ALARM_METRICS = 10;
const NO_SCORES_ALARM_PERIOD_SECONDS = 3600;
const DEFAULT_NO_SCORES_WINDOW_HOURS = 24;
// CloudWatch's longest evaluation range for periods of an hour or more: 168 hours.
const MAX_NO_SCORES_WINDOW_HOURS = ALARM_MAX_EVALUATION_RANGE_SECONDS / NO_SCORES_ALARM_PERIOD_SECONDS;
const MAX_DESCRIPTION_LENGTH = 200;
const MAX_RATING_LABEL_LENGTH = 100;
const AGENTCORE_NAME_MAX_LENGTH = 48;
const NAME_HASH_LENGTH = 8;
const BUILTIN_PREFIX = 'Builtin.';
const THIRD_PARTY_PREFIX = 'ThirdParty.';
const EVALUATOR_LEVELS = new Set(['TOOL_CALL', 'TRACE', 'SESSION']);
const SCORE_STATISTICS = new Set(['Average', 'Minimum']);
const MAP_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const ENDPOINT_NAME_PATTERN = /^[a-zA-Z]\w{0,47}$/;
// AgentCore Runtime id, per the bedrock-agentcore-control API reference (GetAgentRuntime agentRuntimeId).
const RUNTIME_ID_PATTERN = /^[a-zA-Z]\w{0,99}-[a-zA-Z0-9]{10}$/;
// A Lambda function ARN, optionally qualified by a version or alias, split into its parts.
const LAMBDA_FUNCTION_ARN_PATTERN = /^arn:([^:]+):lambda:([^:]+):([^:]+):function:([^:]+)(?::([^:]+))?$/;
// The shapes a part must have when the stack's own value is not known at synth.
const PARTITION_PATTERN = /^aws(-[a-z]+)*$/;
const REGION_PATTERN = /^[a-z]{2,4}(-[a-z]+)+-\d+$/;
const ACCOUNT_PATTERN = /^\d{12}$/;
const LAMBDA_FUNCTION_NAME_PATTERN = /^[\w-]{1,64}$/;
const LAMBDA_QUALIFIER_PATTERN = /^(\$LATEST|[\w-]{1,128})$/;
// Characters allowed beside a token in an ARN part, which excludes the wildcards * and ?.
const TOKEN_NEIGHBOUR_PATTERN = /^[\w-]*$/;
const WILDCARD_PATTERN = /[*?]/;
// An SSM dynamic reference, `{{resolve:ssm:<parameter name>[:<version>]}}`, which some config references
// become.
const DYNAMIC_REFERENCE_PATTERN = /\{\{resolve:ssm:[\w./-]+(?::\d+)?\}\}/g;
// What CDK returns for an SSM parameter lookup before the lookup has run (see isUnresolvedAtSynth).
const SSM_LOOKUP_PLACEHOLDER_PATTERN = /^dummy-value-for-[\w./-]+$/;
// A variable in an Fn::Sub template.
const SUB_VARIABLE_PATTERN = /\$\{[^}]*\}/g;
// Stands in for each part unknown at synth while an ARN is split into parts. A value holding it
// literally is rejected, so config cannot forge an unknown part.
const TOKEN_MARK = '\u0000';
// A value unknown at synth, optionally followed by a version or alias, such as a version's ARN.
const TOKEN_WITH_QUALIFIER_PATTERN = new RegExp(`^${TOKEN_MARK}(?::([^:]+))?$`);
const SSM_DYNAMIC_REFERENCE_PATTERN = /^\{\{resolve:ssm:([^}]+)\}\}$/;

/** The underlying AgentCore Runtime of a harness in this module, as an online evaluation reads it. */
export interface EvaluatedHarnessRuntime {
  /** The harness's underlying runtime id. */
  readonly runtimeId: string;
  /** The harness's underlying runtime name. */
  readonly runtimeName: string;
  /** Whether the harness has a named endpoint besides DEFAULT. */
  readonly hasNamedEndpoint: boolean;
}

/**
 * Resolved notification target and timing for an online evaluation's score alarms and no-scores alarm.
 * The composing module resolves it, creating the topic when asked to; see
 * {@link evaluationAlarmNamePattern} for the names a created topic's grants must cover.
 */
export interface EvaluationAlarmSettings {
  /** ARN of the SNS topic every evaluation alarm notifies. */
  readonly alarmTopicArn: string;
  /** Score alarm period, in seconds. */
  readonly periodSeconds: number;
  /** Score alarm evaluation periods. */
  readonly evaluationPeriods: number;
  /** Score alarm datapoints to alarm. */
  readonly datapointsToAlarm: number;
  /**
   * Set when the module created the topic, whose CloudWatch grants are scoped to this alarm name pattern;
   * every alarm name is then checked against it.
   */
  readonly alarmNamePattern?: string;
}

/** Props for {@link BedrockAgentcoreEvaluationL3Construct}. */
export interface BedrockAgentcoreEvaluationL3ConstructProps extends MdaaL3ConstructProps {
  /**
   * Custom evaluators, keyed by name and referenced from an online evaluation as `config:<name>`. A
   * code-based evaluator's `lambda` must already be a Lambda function ARN: the composing module resolves
   * its own references, such as `generated-function:<name>`, first.
   */
  readonly evaluators?: NamedEvaluatorProps;
  /** Online evaluations, keyed by name. */
  readonly onlineEvaluations?: NamedOnlineEvaluationProps;
  /**
   * The key LLM-judge evaluators are encrypted with. Its policy must let AgentCore Evaluations decrypt
   * them (scoped by `aws:SourceAccount` and an `aws:SourceArn` of `evaluator/*`); this construct does not
   * change it.
   */
  readonly kmsKey: IKey;
  /** The harnesses an online evaluation can reference as `config:<name>`, by name. */
  readonly harnesses?: { readonly [harnessName: string]: EvaluatedHarnessRuntime };
  /** Where the evaluation alarms notify, and their timing. Required when any online evaluation has an alarm. */
  readonly alarmSettings?: EvaluationAlarmSettings;
}

/** The construct's props as its functions read them, with the exclusive pairs widened. */
interface EvaluationsContext {
  readonly evaluators?: NamedEvaluatorFields;
  readonly onlineEvaluations?: NamedOnlineEvaluationProps;
  readonly kmsKey: IKey;
  readonly naming: IMdaaResourceNaming;
  readonly harnesses: { readonly [harnessName: string]: EvaluatedHarnessRuntime };
  readonly alarmSettings?: EvaluationAlarmSettings;
}

/** A custom evaluator as deployed. */
interface DeployedEvaluator {
  readonly name: string;
  readonly config: EvaluatorFields;
  readonly evaluator: bedrockagentcore.CfnEvaluator;
  /** Deployed name, which is also the name its score metric is published under. */
  readonly deployedName: string;
  /** Hash of the configuration, carried in the deployed name. */
  readonly configHash: string;
  readonly judgeModelArn?: string;
  readonly lambdaArn?: string;
}

/** The log group and service name an online evaluation reads its agent's traces from. */
interface EvaluatedAgent {
  readonly logGroupName: string;
  readonly serviceName: string;
}

// ---------------------------------------------------------------------------------------------------
// Names and hashes
// ---------------------------------------------------------------------------------------------------

/** Code-unit order, independent of the locale the synth runs in, so a hash is the same everywhere. */
function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/** Own-property lookup in a config map, so keys such as `constructor` never match a prototype member. */
function ownEntry<T>(map: { readonly [key: string]: T } | undefined, key: string): T | undefined {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/** JSON with object keys sorted, so a hash does not change when YAML keys are reordered. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => compareStrings(a, b));
    const members = entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${members.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Short, stable hash of a value's canonical JSON. */
function configHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').substring(0, NAME_HASH_LENGTH);
}

/**
 * An AgentCore resource name (`^[a-zA-Z][a-zA-Z0-9_]{0,47}$`) built from the naming convention and a
 * config hash, so the name, and with it the resource, changes whenever the hashed config does.
 */
function hashedAgentCoreName(
  naming: IMdaaResourceNaming,
  resource: { readonly type: MdaaResourceType; readonly name: string; readonly hash: string },
): string {
  const baseLength = AGENTCORE_NAME_MAX_LENGTH - NAME_HASH_LENGTH - 1;
  const base = naming
    .withResourceType(resource.type)
    .resourceName(resource.name, baseLength)
    .replace(/\W/g, '_')
    .replace(/^[^a-zA-Z]/, 'e');
  return `${base.substring(0, baseLength)}_${resource.hash}`;
}

/** A construct-id-safe form of an evaluator reference such as `Builtin.Harmfulness` or `config:x`. */
function refSlug(evaluatorRef: string): string {
  return evaluatorRef
    .replace(/^config:/, '')
    .replace(/\W+/g, '-')
    .toLowerCase();
}

/** The construct ids of an online evaluation's config, execution role and policy. */
function onlineEvaluationConstructIds(evaluationName: string): {
  readonly config: string;
  readonly role: string;
  readonly policy: string;
} {
  const config = `online-evaluation-${evaluationName}`;
  return { config, role: `${config}-role`, policy: `${config}-policy` };
}

/**
 * The construct id and the name, before the naming prefix, of a score alarm, or of the no-scores alarm
 * when no evaluator reference is given. Validation and creation share it so the collision check sees the
 * names that are deployed.
 */
function evaluationAlarmIds(
  evaluationName: string,
  evaluatorRef?: string,
): { readonly constructId: string; readonly alarmName: string } {
  const suffix = evaluatorRef === undefined ? 'no-scores' : refSlug(evaluatorRef);
  const constructSuffix = evaluatorRef === undefined ? suffix : `score-${suffix}`;
  return {
    constructId: `online-evaluation-${evaluationName}-${constructSuffix}`,
    alarmName: `${EVALUATION_ALARM_NAME_PREFIX}-${evaluationName}-${suffix}`,
  };
}

/** Whether an evaluator reference names a custom categorical judge, which publishes no score metric. */
function publishesNoScore(evaluatorRef: string, evaluators: NamedEvaluatorFields | undefined): boolean {
  if (!evaluatorRef.startsWith(CONFIG_REF_PREFIX)) {
    return false;
  }
  const custom = ownEntry(evaluators, evaluatorRef.substring(CONFIG_REF_PREFIX.length));
  return Boolean(custom?.llmAsAJudge?.ratingScale.categorical?.length);
}

// ---------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------

function validateDescription(description: string | undefined, location: string): void {
  if (description !== undefined && (description.length < 1 || description.length > MAX_DESCRIPTION_LENGTH)) {
    throw new Error(`${location} description must be 1 to ${MAX_DESCRIPTION_LENGTH} characters.`);
  }
}

function validateMapKey(key: string, location: string): void {
  if (!MAP_KEY_PATTERN.test(key)) {
    throw new Error(`${location} name '${key}' must match ${MAP_KEY_PATTERN.source}.`);
  }
}

function validateLlmAsAJudge(name: string, judge: JudgeFields): void {
  const location = `Evaluator '${name}' llmAsAJudge`;
  if (!judge.instructions?.trim()) {
    throw new Error(`${location}.instructions is required.`);
  }
  if (judge.modelId.includes(':application-inference-profile/')) {
    throw new Error(
      `${location}.modelId cannot be an application inference profile: the foundation models behind it, which ` +
        'the execution role must also be allowed to invoke, cannot be derived at synth. Use a system ' +
        'inference-profile id, a foundation-model id, or a foundation-model ARN.',
    );
  }
  const { numerical, categorical } = judge.ratingScale ?? {};
  // A branch is set when its key is present, as the schema sees it, and the set branch needs an entry.
  const chosen = numerical ?? categorical;
  if ((numerical === undefined) === (categorical === undefined) || !chosen?.length) {
    throw new Error(
      `${location}.ratingScale must set exactly one of numerical or categorical, with at least one entry.`,
    );
  }
  numerical?.forEach(rating => {
    if (!Number.isFinite(rating.value) || rating.value < 0) {
      throw new Error(
        `${location}.ratingScale.numerical value must be a finite number of at least 0 (got ${rating.value}).`,
      );
    }
  });
  [...(numerical ?? []), ...(categorical ?? [])].forEach(rating => {
    if (!rating.label || rating.label.length > MAX_RATING_LABEL_LENGTH) {
      throw new Error(`${location}.ratingScale label must be 1 to ${MAX_RATING_LABEL_LENGTH} characters.`);
    }
  });
}

/** The value, or undefined while it is a token, which cannot be compared at synth. */
function literalOrUndefined(value: string): string | undefined {
  return Token.isUnresolved(value) ? undefined : value;
}

/**
 * Whether an ARN part is acceptable: the stack's own value when that is known, otherwise a value of the
 * right shape. A part holding a token resolves at deploy and is accepted, but not beside a wildcard.
 */
function arnPartMatches(part: string, ownValue: string | undefined, shape: RegExp): boolean {
  if (part.includes(TOKEN_MARK)) {
    return part.split(TOKEN_MARK).every(literal => TOKEN_NEIGHBOUR_PATTERN.test(literal));
  }
  return ownValue === undefined ? shape.test(part) : part === ownValue;
}

/** Literal text with each SSM dynamic reference in it replaced by {@link TOKEN_MARK}. */
function maskDynamicReferences(literal: string): string {
  return literal.replace(DYNAMIC_REFERENCE_PATTERN, TOKEN_MARK);
}

/**
 * Whether a value, with each part unknown at synth replaced by {@link TOKEN_MARK}, is the ARN of one
 * Lambda function in the stack's own partition, region and account, or an unknown value optionally
 * followed by a version or alias.
 */
function isOwnMaskedLambdaArn(stack: Stack, masked: string): boolean {
  const unknownWithQualifier = TOKEN_WITH_QUALIFIER_PATTERN.exec(masked);
  if (unknownWithQualifier) {
    const qualifier = unknownWithQualifier[1];
    return qualifier === undefined || arnPartMatches(qualifier, undefined, LAMBDA_QUALIFIER_PATTERN);
  }
  const parts = LAMBDA_FUNCTION_ARN_PATTERN.exec(masked);
  if (!parts) {
    return false;
  }
  const [, partition, region, account, functionName, qualifier] = parts;
  const ownRegion = literalOrUndefined(stack.region);
  const ownPartition =
    literalOrUndefined(stack.partition) ?? (ownRegion ? RegionInfo.get(ownRegion).partition : undefined);
  return (
    arnPartMatches(partition, ownPartition, PARTITION_PATTERN) &&
    arnPartMatches(region, ownRegion, REGION_PATTERN) &&
    arnPartMatches(account, literalOrUndefined(stack.account), ACCOUNT_PATTERN) &&
    arnPartMatches(functionName, undefined, LAMBDA_FUNCTION_NAME_PATTERN) &&
    (qualifier === undefined || arnPartMatches(qualifier, undefined, LAMBDA_QUALIFIER_PATTERN))
  );
}

/**
 * Whether a value is the ARN of one Lambda function in the stack's own partition, region and account,
 * optionally qualified by a version or alias, as far as can be read without resolving anything. No
 * part may be a wildcard, because the execution role is granted invoke on this ARN and its `:*` form.
 *
 * Each literal part is compared with the stack's own value, or, when that is a token (an
 * environment-agnostic stack), checked for its shape only. A part only known at deploy, a CDK token or
 * an SSM dynamic reference, is accepted here, as `isUnresolvedAtSynth` treats it elsewhere in MDAA; the
 * construct checks a token's resolved form again at synth, and the execution role's invoke grant carries
 * `aws:ResourceAccount` and `aws:RequestedRegion` conditions (see {@link executionRoleStatements}), so a
 * value that resolves to another account or region cannot widen the role.
 */
export function isOwnLambdaFunctionArnOrToken(scope: Construct, value: string): boolean {
  if (value.includes(TOKEN_MARK)) {
    return false;
  }
  // The real value is checked on the synth pass after the lookup has run.
  if (SSM_LOOKUP_PLACEHOLDER_PATTERN.test(value)) {
    return true;
  }
  const masked = Tokenization.reverseString(value)
    .mapTokens({ mapToken: () => TOKEN_MARK })
    .join(new StringConcat());
  return isOwnMaskedLambdaArn(Stack.of(scope), maskDynamicReferences(String(masked)));
}

/**
 * A resolved CloudFormation expression with each part unknown at synth replaced by {@link TOKEN_MARK}:
 * the literal parts of an `Fn::Join` or of an `Fn::Sub` template. Undefined for any other expression,
 * such as `Ref`, `Fn::GetAtt` or `Fn::If`, which is one value only known at deploy.
 */
function maskResolvedExpression(resolved: unknown): string | undefined {
  if (typeof resolved !== 'object' || resolved === null) {
    return undefined;
  }
  if ('Fn::Join' in resolved) {
    const join = resolved['Fn::Join'];
    if (Array.isArray(join) && typeof join[0] === 'string' && Array.isArray(join[1])) {
      const delimiter: string = join[0];
      const parts: unknown[] = join[1];
      return parts.map(part => (typeof part === 'string' ? maskDynamicReferences(part) : TOKEN_MARK)).join(delimiter);
    }
  }
  if ('Fn::Sub' in resolved) {
    const sub = resolved['Fn::Sub'];
    const template: unknown = Array.isArray(sub) ? sub[0] : sub;
    if (typeof template === 'string') {
      return maskDynamicReferences(template.replace(SUB_VARIABLE_PATTERN, TOKEN_MARK));
    }
  }
  return undefined;
}

/**
 * Whether a value holding a CDK token is still the ARN of one own-stack function once resolved. Run at
 * synth, once Lazy values are final: a value that resolves to a string is checked in full, a join or an
 * `Fn::Sub` template part by part, and any other expression for wildcards only.
 */
function isOwnResolvedLambdaArn(scope: Construct, value: string): boolean {
  const stack = Stack.of(scope);
  const resolved: unknown = stack.resolve(value);
  if (typeof resolved === 'string') {
    return !Token.isUnresolved(resolved) && isOwnLambdaFunctionArnOrToken(scope, resolved);
  }
  const template = JSON.stringify(resolved);
  if (template === undefined || WILDCARD_PATTERN.test(template) || template.includes(String.raw`\u0000`)) {
    return false;
  }
  const masked = maskResolvedExpression(resolved);
  return masked === undefined || isOwnMaskedLambdaArn(stack, masked);
}

function validateCodeBased(scope: Construct, name: string, code: EvaluatorCodeBasedProps): void {
  const location = `Evaluator '${name}' codeBased`;
  const lambda = code.lambda?.trim();
  const mustBe = `${location}.lambda must be a Lambda function ARN in this stack's partition, region and account, with no wildcard`;
  if (!lambda || !isOwnLambdaFunctionArnOrToken(scope, lambda)) {
    throw new Error(`${mustBe} (got '${code.lambda}').`);
  }
  if (Token.isUnresolved(lambda)) {
    // A token is read once resolved, at synth, so a Lazy value is checked as it is deployed.
    scope.node.addValidation({
      validate: () =>
        isOwnResolvedLambdaArn(scope, lambda)
          ? []
          : [`${mustBe} (got ${JSON.stringify(Stack.of(scope).resolve(lambda))}).`],
    });
  }
  const timeout = code.timeoutSeconds;
  if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 300)) {
    throw new Error(`${location}.timeoutSeconds must be a whole number from 1 to 300 (got ${timeout}).`);
  }
}

function validateEvaluator(scope: Construct, name: string, evaluator: EvaluatorFields): void {
  validateMapKey(name, 'Evaluator');
  if (!EVALUATOR_LEVELS.has(evaluator.level)) {
    throw new Error(`Evaluator '${name}' level must be one of ${[...EVALUATOR_LEVELS].join(', ')}.`);
  }
  validateDescription(evaluator.description, `Evaluator '${name}'`);
  if ((evaluator.llmAsAJudge === undefined) === (evaluator.codeBased === undefined)) {
    throw new Error(`Evaluator '${name}' must set exactly one of llmAsAJudge or codeBased.`);
  }
  if (evaluator.llmAsAJudge) {
    validateLlmAsAJudge(name, evaluator.llmAsAJudge);
  }
  if (evaluator.codeBased) {
    validateCodeBased(scope, name, evaluator.codeBased);
  }
}

function validateAgent(name: string, agent: AgentFields | undefined, context: EvaluationsContext): void {
  const location = `Online evaluation '${name}' agent`;
  if (agent === undefined || (agent.harness === undefined) === (agent.runtime === undefined)) {
    throw new Error(`${location} must set exactly one of harness or runtime.`);
  }
  if (agent.harness !== undefined) {
    const harnessName = agent.harness.startsWith(CONFIG_REF_PREFIX)
      ? agent.harness.substring(CONFIG_REF_PREFIX.length)
      : undefined;
    if (!harnessName || !ownEntry(context.harnesses, harnessName)) {
      throw new Error(
        `${location}.harness must be config:<name> naming a harness in this module (got '${agent.harness}').`,
      );
    }
  }
  if (agent.runtime !== undefined) {
    const { id, endpoint } = agent.runtime;
    const isReference = Token.isUnresolved(id) || SSM_DYNAMIC_REFERENCE_PATTERN.test(id ?? '');
    if (!id || (!isReference && !RUNTIME_ID_PATTERN.test(id))) {
      throw new Error(`${location}.runtime.id must be an ssm: reference or an AgentCore Runtime id (got '${id}').`);
    }
    if (endpoint !== undefined && !ENDPOINT_NAME_PATTERN.test(endpoint)) {
      throw new Error(`${location}.runtime.endpoint must match ${ENDPOINT_NAME_PATTERN.source} (got '${endpoint}').`);
    }
  }
}

function validateEvaluatorRefs(name: string, evaluation: OnlineEvaluationProps, context: EvaluationsContext): void {
  const location = `Online evaluation '${name}' evaluators`;
  const refs = evaluation.evaluators ?? [];
  if (refs.length < 1 || refs.length > MAX_EVALUATORS_PER_CONFIG) {
    throw new Error(`${location} must list 1 to ${MAX_EVALUATORS_PER_CONFIG} evaluators.`);
  }
  if (new Set(refs).size !== refs.length) {
    throw new Error(`${location} must not list an evaluator twice.`);
  }
  refs.forEach(ref => {
    if (ref.startsWith(CONFIG_REF_PREFIX)) {
      if (!ownEntry(context.evaluators, ref.substring(CONFIG_REF_PREFIX.length))) {
        throw new Error(`${location} references '${ref}', which is not in this module's evaluators.`);
      }
    } else if (!ref.startsWith(BUILTIN_PREFIX) && !ref.startsWith(THIRD_PARTY_PREFIX)) {
      throw new Error(
        `${location} entry '${ref}' must be a built-in id (Builtin.<Name>), a ThirdParty.* id, or config:<name>.`,
      );
    }
  });
}

function validateScoreAlarm(
  name: string,
  alarm: { readonly ref: string; readonly props: EvaluationScoreAlarmProps },
  context: EvaluationsContext,
): void {
  const location = `Online evaluation '${name}' scoreAlarms '${alarm.ref}'`;
  if (typeof alarm.props.threshold !== 'number' || !Number.isFinite(alarm.props.threshold)) {
    throw new TypeError(`${location}.threshold must be a number.`);
  }
  if (alarm.props.statistic !== undefined && !SCORE_STATISTICS.has(alarm.props.statistic)) {
    throw new Error(`${location}.statistic must be one of ${[...SCORE_STATISTICS].join(', ')}.`);
  }
  if (publishesNoScore(alarm.ref, context.evaluators)) {
    throw new Error(`${location}: a categorical evaluator publishes no score metric, so it cannot be alarmed on.`);
  }
}

function validateOnlineEvaluation(name: string, evaluation: OnlineEvaluationProps, context: EvaluationsContext): void {
  validateMapKey(name, 'Online evaluation');
  validateAgent(name, evaluation.agent, context);
  const sampling = evaluation.samplingPercentage;
  if (!Number.isFinite(sampling) || sampling < 0.01 || sampling > 100) {
    throw new Error(`Online evaluation '${name}' samplingPercentage must be from 0.01 to 100 (got ${sampling}).`);
  }
  validateEvaluatorRefs(name, evaluation, context);
  validateDescription(evaluation.description, `Online evaluation '${name}'`);
  const timeout = evaluation.sessionTimeoutMinutes;
  if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 60)) {
    throw new Error(`Online evaluation '${name}' sessionTimeoutMinutes must be a whole number from 1 to 60.`);
  }
  validateNoScoresAlarm(name, evaluation, context);
  Object.entries(evaluation.scoreAlarms ?? {}).forEach(([ref, props]) => {
    if (!evaluation.evaluators.includes(ref)) {
      throw new Error(`Online evaluation '${name}' scoreAlarms key '${ref}' is not listed in its evaluators.`);
    }
    validateScoreAlarm(name, { ref, props }, context);
  });
}

/**
 * Rejects two keys whose generated names can collide. Deployed names and SSM paths are lowercased, and an
 * AgentCore name turns `-` into `_`, so keys equal once lowercased with `-` read as `_` can share one
 * (whether they do depends on the naming prefix and the config hash). An export name drops `-` entirely
 * ({@link MdaaParamAndOutput}), so keys equal once lowercased with `-` dropped share one export. `a_b`
 * beside `ab` matches neither and is allowed.
 */
function validateDistinctIgnoringCase(keys: string[], location: string): void {
  const forms: {
    readonly names: string;
    readonly of: (key: string) => string;
    readonly seen: Map<string, string>;
  }[] = [
    {
      names: 'differ only in case or by - and _, so their deployed, SSM and AgentCore names',
      of: key => key.toLowerCase().replace(/-/g, '_'),
      seen: new Map(),
    },
    {
      names: 'differ only in case or by -, so their CloudFormation export names, which drop -,',
      of: key => key.toLowerCase().replace(/-/g, ''),
      seen: new Map(),
    },
  ];
  keys.forEach(key => {
    forms.forEach(form => {
      const other = form.seen.get(form.of(key));
      if (other !== undefined) {
        throw new Error(`${location} names '${other}' and '${key}' ${form.names} can collide.`);
      }
      form.seen.set(form.of(key), key);
    });
  });
}

/** Whether an online evaluation gets the no-scores alarm, which is on unless explicitly disabled. */
function noScoresAlarmEnabled(evaluation: OnlineEvaluationProps): boolean {
  return evaluation.noScoresAlarm?.enabled !== false;
}

/**
 * Rejects a no-scores alarm window CloudWatch would refuse, checked even when the alarm is disabled, or an
 * enabled alarm with no score metric to watch.
 */
function validateNoScoresAlarm(name: string, evaluation: OnlineEvaluationProps, context: EvaluationsContext): void {
  const location = `Online evaluation '${name}' noScoresAlarm`;
  const windowHours = evaluation.noScoresAlarm?.windowHours;
  if (
    windowHours !== undefined &&
    (!Number.isInteger(windowHours) || windowHours < 1 || windowHours > MAX_NO_SCORES_WINDOW_HOURS)
  ) {
    throw new Error(
      `${location}.windowHours must be a whole number from 1 to ${MAX_NO_SCORES_WINDOW_HOURS} (got ${windowHours}).`,
    );
  }
  if (!noScoresAlarmEnabled(evaluation)) {
    return;
  }
  if (evaluation.evaluators.every(ref => publishesNoScore(ref, context.evaluators))) {
    throw new Error(
      `${location}: every evaluator is categorical and publishes no score metric, so the alarm would always fire. ` +
        'Set noScoresAlarm.enabled: false.',
    );
  }
}

/**
 * Rejects two names that would generate the same construct id or alarm name, which an evaluation name, an
 * evaluator name, an evaluator reference and the `no-scores` suffix can do: evaluations `x` and
 * `x-no-scores`, evaluators `x` and `x-id`, or a score alarm on `config:no-scores`. CDK fails on a
 * repeated construct id with no hint of the config key, and a repeated alarm name deploys two alarms and
 * two SSM parameters under one name. Alarm names are compared
 * lowercased, as the default naming deploys them; it keeps `_` and `-` apart, so a custom naming module
 * that turns `_` into `-` could still deploy two alarms under one name.
 */
function validateGeneratedNames(context: EvaluationsContext): void {
  const constructIds = new Map<string, string>();
  const alarmNames = new Map<string, string>();
  const claim = (
    seen: Map<string, string>,
    generated: { readonly key: string; readonly kind: string },
    source: string,
  ) => {
    const other = seen.get(generated.key);
    if (other !== undefined) {
      throw new Error(
        `${other} and ${source} would both create the ${generated.kind} '${generated.key}'. Rename one of them.`,
      );
    }
    seen.set(generated.key, source);
  };
  const claimAlarm = (ids: { readonly constructId: string; readonly alarmName: string }, source: string) => {
    claim(constructIds, { key: ids.constructId, kind: 'construct id' }, source);
    claim(alarmNames, { key: ids.alarmName.toLowerCase(), kind: 'alarm name' }, source);
  };
  Object.keys(context.evaluators ?? {}).forEach(name => {
    const location = `Evaluator '${name}'`;
    // The evaluator itself, then the construct ids MdaaParamAndOutput generates for its outputs.
    [`evaluator-${name}`, ...['id', 'arn', 'name'].map(output => `evaluator-${name}-${output}`)].forEach(key =>
      claim(constructIds, { key, kind: 'construct id' }, location),
    );
  });
  Object.entries(context.onlineEvaluations ?? {}).forEach(([name, evaluation]) => {
    const location = `Online evaluation '${name}'`;
    Object.values(onlineEvaluationConstructIds(name)).forEach(key =>
      claim(constructIds, { key, kind: 'construct id' }, location),
    );
    Object.keys(evaluation.scoreAlarms ?? {}).forEach(ref =>
      claimAlarm(evaluationAlarmIds(name, ref), `${location} scoreAlarms '${ref}'`),
    );
    if (noScoresAlarmEnabled(evaluation)) {
      claimAlarm(evaluationAlarmIds(name), `${location} noScoresAlarm`);
    }
  });
}

/**
 * The online evaluations that have an alarm: score alarms, or the no-scores alarm, which is on unless
 * `noScoresAlarm.enabled` is false. Each of them needs {@link EvaluationAlarmSettings} to notify.
 */
export function alarmedOnlineEvaluations(onlineEvaluations: NamedOnlineEvaluationProps | undefined): string[] {
  return Object.entries(onlineEvaluations ?? {})
    .filter(
      ([, evaluation]) => Object.keys(evaluation.scoreAlarms ?? {}).length > 0 || noScoresAlarmEnabled(evaluation),
    )
    .map(([name]) => name);
}

/**
 * Rejects an alarm with nowhere to notify, which would deploy an evaluation nobody hears from, and score
 * alarm timing CloudWatch would refuse.
 */
function validateAlarmSettings(context: EvaluationsContext): void {
  const alarmed = alarmedOnlineEvaluations(context.onlineEvaluations);
  const settings = context.alarmSettings;
  if (!settings) {
    if (alarmed.length > 0) {
      const evaluationList = alarmed.map(name => `'${name}'`).join(', ');
      throw new Error(
        `Online evaluations ${evaluationList} have alarms (scoreAlarms, or the ` +
          'no-scores alarm, which is on unless noScoresAlarm.enabled is false), which require alarmSettings to set ' +
          'the notification target.',
      );
    }
    return;
  }
  const propNames = {
    period: 'alarmSettings.periodSeconds',
    evaluationPeriods: 'alarmSettings.evaluationPeriods',
    datapointsToAlarm: 'alarmSettings.datapointsToAlarm',
  };
  validateAlarmPeriodSeconds(settings.periodSeconds, propNames.period);
  validateAlarmEvaluationRange(settings, propNames);
  validateDatapointsToAlarm(settings, propNames);
}

/**
 * Validates the evaluation config before anything is created.
 *
 * @throws Error naming the offending key for any value CloudFormation or the service would reject,
 *         or that would deploy into an evaluation or alarm that silently never works
 */
function validateEvaluations(scope: Construct, context: EvaluationsContext): void {
  validateDistinctIgnoringCase(Object.keys(context.evaluators ?? {}), 'Evaluator');
  validateDistinctIgnoringCase(Object.keys(context.onlineEvaluations ?? {}), 'Online evaluation');
  Object.entries(context.evaluators ?? {}).forEach(([name, evaluator]) => validateEvaluator(scope, name, evaluator));
  Object.entries(context.onlineEvaluations ?? {}).forEach(([name, evaluation]) =>
    validateOnlineEvaluation(name, evaluation, context),
  );
  validateGeneratedNames(context);
  validateAlarmSettings(context);
}

// ---------------------------------------------------------------------------------------------------
// Custom evaluators
// ---------------------------------------------------------------------------------------------------

function evaluatorConfigProperty(
  name: string,
  evaluator: EvaluatorFields,
  lambdaArn: string | undefined,
): bedrockagentcore.CfnEvaluator.EvaluatorConfigProperty {
  const judge = evaluator.llmAsAJudge;
  if (judge) {
    return {
      llmAsAJudge: {
        instructions: judge.instructions,
        ratingScale: {
          numerical: judge.ratingScale.numerical,
          categorical: judge.ratingScale.categorical,
        },
        modelConfig: {
          bedrockEvaluatorModelConfig: { modelId: judge.modelId, inferenceConfig: judge.inferenceConfig },
        },
      },
    };
  }
  if (!lambdaArn) {
    throw new Error(`Internal error: evaluator '${name}' has neither a judge model nor a Lambda function.`);
  }
  return {
    codeBased: {
      lambdaConfig: { lambdaArn, lambdaTimeoutInSeconds: evaluator.codeBased?.timeoutSeconds },
    },
  };
}

/**
 * Creates one `AWS::BedrockAgentCore::Evaluator` per custom evaluator. The deployed name carries a hash
 * of the evaluator's configuration: `EvaluatorName` is replace-on-change, so an edit creates a new
 * evaluator instead of updating one an enabled online evaluation has locked.
 */
function createEvaluators(scope: Construct, context: EvaluationsContext): Map<string, DeployedEvaluator> {
  const stack = Stack.of(scope);
  const deployed = new Map<string, DeployedEvaluator>();
  Object.entries(context.evaluators ?? {}).forEach(([name, config]) => {
    const lambdaArn = config.codeBased?.lambda;
    const judgeModelArn = config.llmAsAJudge
      ? resolveModelArn(config.llmAsAJudge.modelId, stack.partition, stack.region, stack.account)
      : undefined;
    // The deployed name is mostly naming prefix and hash, so the description says which evaluator it is.
    const description = config.description ?? `Evaluator ${name}`;
    const evaluatorConfig = evaluatorConfigProperty(name, config, lambdaArn);
    // Only a judge has instructions and a rating scale to encrypt.
    const kmsKeyArn = config.llmAsAJudge ? context.kmsKey.keyArn : undefined;
    // Hash every value CloudFormation would otherwise update in place, which a locked evaluator refuses,
    // as deployed: tokens are resolved to their CloudFormation form (a Ref or GetAtt is stable across
    // synths, while CDK numbers token text from a random start).
    const hash = configHash(stack.resolve({ level: config.level, description, evaluatorConfig, kmsKeyArn }));
    const deployedName = hashedAgentCoreName(context.naming, {
      type: MdaaResourceType.BEDROCK_AGENTCORE_EVALUATOR,
      name,
      hash,
    });
    const evaluator = new bedrockagentcore.CfnEvaluator(scope, `evaluator-${name}`, {
      evaluatorName: deployedName,
      level: config.level,
      description,
      evaluatorConfig,
      kmsKeyArn,
    });
    deployed.set(name, { name, config, evaluator, deployedName, configHash: hash, judgeModelArn, lambdaArn });
    [
      { name: 'id', value: evaluator.attrEvaluatorId },
      { name: 'arn', value: evaluator.attrEvaluatorArn },
      { name: 'name', value: deployedName },
    ].forEach(
      output =>
        new MdaaParamAndOutput(scope, {
          naming: context.naming,
          resourceType: 'evaluator',
          resourceId: name,
          ...output,
        }),
    );
  });
  return deployed;
}

// ---------------------------------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------------------------------

/**
 * A runtime id to split at synth or deploy. An `ssm:` value reaches the construct as a CloudFormation
 * dynamic reference, which `Fn::Split` would split as literal text, so it is read through an SSM
 * parameter instead.
 */
function runtimeIdValue(scope: Construct, id: string): string {
  const ssmPath = SSM_DYNAMIC_REFERENCE_PATTERN.exec(id)?.[1];
  return ssmPath ? MdaaStringParameter.valueForStringParameter(Stack.of(scope), ssmPath) : id;
}

/**
 * The log group an online evaluation reads, and the `service.name` its agent's spans carry:
 * `/aws/bedrock-agentcore/runtimes/<runtime id>-<endpoint>` and `<runtime name>.<endpoint>`. The
 * runtime name is the runtime id before its `-`: the id is `<name>-<10 characters>` and a name has
 * no hyphen.
 */
function resolveEvaluatedAgent(scope: Construct, agent: AgentFields, context: EvaluationsContext): EvaluatedAgent {
  if (agent.harness) {
    const harnessName = agent.harness.substring(CONFIG_REF_PREFIX.length);
    const harness = context.harnesses[harnessName];
    if (harness.hasNamedEndpoint) {
      // A named harness endpoint's log group and service-name qualifier are not documented, so only
      // DEFAULT can be addressed, and a config covers one service name.
      Annotations.of(scope).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-evaluation:evaluationHarnessDefaultEndpointOnly',
        `An online evaluation of harness '${harnessName}' scores traffic through its DEFAULT endpoint only. ` +
          'Invocations through its named endpoint are not evaluated.',
      );
    }
    return {
      logGroupName: `/aws/bedrock-agentcore/runtimes/${harness.runtimeId}-${DEFAULT_ENDPOINT}`,
      serviceName: `${harness.runtimeName}.${DEFAULT_ENDPOINT}`,
    };
  }
  const runtime = agent.runtime;
  if (!runtime) {
    throw new Error('Internal error: an online evaluation agent has neither a harness nor a runtime.');
  }
  const endpoint = runtime.endpoint ?? DEFAULT_ENDPOINT;
  const runtimeId = runtimeIdValue(scope, runtime.id);
  const runtimeName = Token.isUnresolved(runtimeId) ? Fn.select(0, Fn.split('-', runtimeId)) : runtimeId.split('-')[0];
  return {
    logGroupName: `/aws/bedrock-agentcore/runtimes/${runtimeId}-${endpoint}`,
    serviceName: `${runtimeName}.${endpoint}`,
  };
}

// ---------------------------------------------------------------------------------------------------
// Execution role
// ---------------------------------------------------------------------------------------------------

function judgeModelStatements(judgeModelArns: string[]): PolicyStatement[] {
  if (judgeModelArns.length === 0) {
    return [];
  }
  const statements = [
    new PolicyStatement({
      sid: 'BedrockJudgeModelInvocation',
      effect: Effect.ALLOW,
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: judgeModelArns,
    }),
  ];
  // A system inference profile routes to its foundation model in each destination region, which needs
  // its own grant, usable only through that profile.
  judgeModelArns.forEach((profileArn, index) => {
    const foundationModelArns = inferenceProfileFoundationModelArns(profileArn);
    if (foundationModelArns.length > 0) {
      statements.push(
        new PolicyStatement({
          sid: `BedrockJudgeProfileModelInvocation${index}`,
          effect: Effect.ALLOW,
          actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
          resources: foundationModelArns,
          conditions: { StringLike: { 'bedrock:InferenceProfileArn': profileArn } },
        }),
      );
    }
  });
  return statements;
}

/**
 * The execution role's permissions: read the agent's traces and write results back to the same log
 * group, and nothing account-wide beyond `logs:DescribeLogGroups`, which takes no resource. Judge model
 * and Lambda grants cover only the custom evaluators this evaluation runs.
 */
function executionRoleStatements(
  scope: Construct,
  agent: EvaluatedAgent,
  evaluators: DeployedEvaluator[],
): PolicyStatement[] {
  const { partition, region, account } = Stack.of(scope);
  const logGroupArn = `arn:${partition}:logs:${region}:${account}:log-group:${agent.logGroupName}`;
  const spansLogGroupArn = `arn:${partition}:logs:${region}:${account}:log-group:aws/spans`;
  const judgeModelArns = [...new Set(evaluators.flatMap(evaluator => evaluator.judgeModelArn ?? []))];
  const lambdaArns = [...new Set(evaluators.flatMap(evaluator => evaluator.lambdaArn ?? []))];
  return [
    new PolicyStatement({
      sid: 'CloudWatchLogsDescribe',
      effect: Effect.ALLOW,
      actions: ['logs:DescribeLogGroups'],
      resources: [`arn:${partition}:logs:${region}:${account}:log-group:*`],
    }),
    new PolicyStatement({
      sid: 'AgentTraceRead',
      effect: Effect.ALLOW,
      actions: ['logs:StartQuery', 'logs:GetQueryResults'],
      resources: [logGroupArn, `${logGroupArn}:*`],
    }),
    new PolicyStatement({
      sid: 'EvaluationResultWrite',
      effect: Effect.ALLOW,
      actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [`${logGroupArn}:*`],
    }),
    // Field indexes, not data: AWS grants them on the shared aws/spans group, and spans here go to the
    // agent's own group, so both. Reading stays on the agent's group only.
    new PolicyStatement({
      sid: 'AgentTraceIndexPolicy',
      effect: Effect.ALLOW,
      actions: ['logs:DescribeIndexPolicies', 'logs:PutIndexPolicy'],
      resources: [logGroupArn, `${logGroupArn}:*`, spansLogGroupArn, `${spansLogGroupArn}:*`],
    }),
    ...judgeModelStatements(judgeModelArns),
    ...(lambdaArns.length > 0
      ? [
          new PolicyStatement({
            sid: 'CodeEvaluatorInvocation',
            effect: Effect.ALLOW,
            actions: ['lambda:InvokeFunction', 'lambda:GetFunction'],
            resources: lambdaArns.flatMap(arn => [arn, `${arn}:*`]),
            // A value only known at deploy could resolve to a function in another account or region, which
            // synth cannot read. These conditions keep the grant inside this stack's own account and
            // region whatever it resolves to. Inside them, a value resolving to a wildcard, or to an ARN
            // prefix the `:*` form turns into one, can still widen it.
            conditions: {
              StringEquals: { 'aws:ResourceAccount': account, 'aws:RequestedRegion': region },
            },
          }),
        ]
      : []),
  ];
}

/**
 * One execution role per online evaluation, trusted by AgentCore with the confused-deputy conditions
 * AWS documents. The name follows the module's naming convention, so the deployer's `iam:PassRole`
 * can be scoped to the module's naming prefix. `aws:SourceArn` stays at the documented `evaluator/*` and
 * `online-evaluation-config/*`: the service may present a different ARN at role validation, as it
 * does for harnesses, so a name-scoped pattern risks failing every deployment.
 */
function createExecutionRole(
  scope: Construct,
  evaluation: { readonly name: string; readonly agent: EvaluatedAgent; readonly evaluators: DeployedEvaluator[] },
  naming: IMdaaResourceNaming,
): { readonly role: MdaaRole; readonly policy: MdaaManagedPolicy } {
  const { partition, region, account } = Stack.of(scope);
  const ids = onlineEvaluationConstructIds(evaluation.name);
  const role = new MdaaRole(scope, ids.role, {
    naming,
    roleName: `${EVALUATION_ROLE_NAME_PREFIX}-${evaluation.name}`,
    description: `Execution role for AgentCore online evaluation ${evaluation.name}`,
    assumedBy: new ServicePrincipal(EVALUATION_SERVICE_PRINCIPAL, {
      conditions: {
        StringEquals: { 'aws:SourceAccount': account, 'aws:ResourceAccount': account },
        ArnLike: {
          'aws:SourceArn': [
            `arn:${partition}:bedrock-agentcore:${region}:${account}:evaluator/*`,
            `arn:${partition}:bedrock-agentcore:${region}:${account}:online-evaluation-config/*`,
          ],
        },
      },
    }),
  });
  const policy = new MdaaManagedPolicy(scope, ids.policy, {
    naming,
    managedPolicyName: `${EVALUATION_ROLE_NAME_PREFIX}-${evaluation.name}`,
    description: `Permissions for AgentCore online evaluation ${evaluation.name}`,
    roles: [role],
    document: new PolicyDocument({
      statements: executionRoleStatements(scope, evaluation.agent, evaluation.evaluators),
    }),
  });
  MdaaNagSuppressions.addCodeResourceSuppressions(
    policy,
    [
      {
        id: 'AwsSolutions-IAM5',
        reason:
          'CloudWatch Logs: logs:DescribeLogGroups supports no resource-level permission ' +
          '(https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatchlogs.html), ' +
          "so it is scoped to the log-group resource type; the other log wildcards are the evaluated agent's own " +
          'log streams and those of the aws/spans group the index-policy grant covers. Amazon Bedrock: a judge ' +
          'behind a system inference profile is granted its foundation model in every destination region, ' +
          'usable only through that profile ' +
          '(https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html). ' +
          'AWS Lambda: code evaluators add the :* qualifier form so versions and aliases resolve ' +
          '(https://docs.aws.amazon.com/service-authorization/latest/reference/list_awslambda.html).',
      },
    ],
    true,
  );
  return { role, policy };
}

// ---------------------------------------------------------------------------------------------------
// Score alarms
// ---------------------------------------------------------------------------------------------------

/**
 * The name pattern every evaluation alarm, score and no-scores, matches: `<naming prefix>-evaluation-score-*`.
 * A notification topic created for the alarms scopes its CloudWatch grants to it.
 */
export function evaluationAlarmNamePattern(naming: IMdaaResourceNaming): string {
  const prefix = naming.withResourceType(MdaaResourceType.CLOUDWATCH_ALARM).resourceName(EVALUATION_ALARM_NAME_PREFIX);
  return `${prefix}-*`;
}

/** The metric an evaluator's scores are published under: its id for a built-in, its name for a custom evaluator. */
function scoreMetricName(evaluatorRef: string, deployed: Map<string, DeployedEvaluator>): string {
  const custom = evaluatorRef.startsWith(CONFIG_REF_PREFIX)
    ? deployed.get(evaluatorRef.substring(CONFIG_REF_PREFIX.length))
    : undefined;
  return custom ? custom.deployedName : evaluatorRef;
}

function createScoreAlarms(
  scope: Construct,
  evaluation: { readonly name: string; readonly props: OnlineEvaluationProps; readonly agent: EvaluatedAgent },
  context: {
    readonly settings?: EvaluationAlarmSettings;
    readonly deployed: Map<string, DeployedEvaluator>;
    readonly naming: IMdaaResourceNaming;
  },
): void {
  const { settings } = context;
  if (!settings) {
    return;
  }
  Object.entries(evaluation.props.scoreAlarms ?? {}).forEach(([ref, alarm]) => {
    const ids = evaluationAlarmIds(evaluation.name, ref);
    const alarmName = context.naming
      .withResourceType(MdaaResourceType.CLOUDWATCH_ALARM)
      .resourceName(ids.alarmName, 255);
    if (settings.alarmNamePattern) {
      validateAlarmNameMatchesPattern(alarmName, settings.alarmNamePattern);
    }
    const statistic = alarm.statistic ?? 'Average';
    new MdaaAlarm(scope, ids.constructId, {
      naming: context.naming,
      alarmName,
      alarmDescription:
        `${statistic} ${ref} score of online evaluation ${evaluation.name} fell below ${alarm.threshold}. ` +
        'Treat this as a security signal for agent behaviour, not a quality regression. Scores arrive minutes ' +
        "after the invocation; the results are in the agent's log group (attributes.gen_ai.evaluation.*).",
      metricName: scoreMetricName(ref, context.deployed),
      namespace: EVALUATION_METRIC_NAMESPACE,
      statistic,
      period: settings.periodSeconds,
      dimensions: { [EVALUATION_METRIC_SERVICE_DIMENSION]: evaluation.agent.serviceName },
      threshold: alarm.threshold,
      comparisonOperator: 'LessThanThreshold',
      evaluationPeriods: settings.evaluationPeriods,
      datapointsToAlarm: settings.datapointsToAlarm,
      treatMissingData: 'notBreaching',
      alarmActions: [settings.alarmTopicArn],
    });
  });
}

/**
 * The score metrics an online evaluation publishes, in config order: one per evaluator that scores
 * numerically. A categorical judge publishes no metric.
 */
function publishedScoreMetrics(
  props: OnlineEvaluationProps,
  context: { readonly evaluators?: NamedEvaluatorFields; readonly deployed: Map<string, DeployedEvaluator> },
): string[] {
  return props.evaluators
    .filter(ref => !publishesNoScore(ref, context.evaluators))
    .map(ref => scoreMetricName(ref, context.deployed));
}

/** `1 hour`, `24 hours`. */
function hoursText(hours: number): string {
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/**
 * The score metrics the no-scores alarm watches: a metric math alarm reads at most 10, so the first 10
 * numeric evaluators in config order, with a synth warning when more are listed.
 */
function watchedScoreMetrics(
  scope: Construct,
  evaluation: { readonly name: string; readonly props: OnlineEvaluationProps },
  context: { readonly evaluators?: NamedEvaluatorFields; readonly deployed: Map<string, DeployedEvaluator> },
): string[] {
  const published = publishedScoreMetrics(evaluation.props, context);
  if (published.length > MAX_ALARM_METRICS) {
    Annotations.of(scope).addWarningV2(
      '@aws-mdaa/bedrock-agentcore-evaluation:noScoresAlarmMetricLimit',
      `The no-scores alarm of online evaluation '${evaluation.name}' watches its first ${MAX_ALARM_METRICS} numeric ` +
        `evaluators of ${published.length}, a metric math alarm's limit. List first the evaluators most sessions ` +
        'trigger, such as session-level ones, or it can fire while the others still score.',
    );
  }
  return published.slice(0, MAX_ALARM_METRICS);
}

/** Each metric's hourly sample count, filled with 0 where missing and summed: the scores published per hour. */
function scoresPerHourQueries(metricNames: string[], serviceName: string): MetricDataQueryProps[] {
  return [
    ...metricNames.map((metricName, index) => ({
      id: `m${index}`,
      metricName,
      namespace: EVALUATION_METRIC_NAMESPACE,
      statistic: 'SampleCount',
      period: NO_SCORES_ALARM_PERIOD_SECONDS,
      dimensions: { [EVALUATION_METRIC_SERVICE_DIMENSION]: serviceName },
      returnData: false,
    })),
    {
      id: 'scores',
      expression: metricNames.map((_, index) => `FILL(m${index}, 0)`).join(' + '),
      label: 'Scores published in the hour',
      returnData: true,
    },
  ];
}

/**
 * Alarms when an online evaluation publishes no score in any hour of a window: the evaluation stopped,
 * its role lost access, the agent's spans moved, or no session was sampled. The alarm fires when every
 * hour of the window has fewer than 1 score. A window with no data at all is breaching too, so the alarm
 * warms up for the window (at most CloudWatch's 48 hours) after it is created, waiting the whole period.
 * CloudWatch does not restart a warm-up on an update, so a change that renames every watched metric (all
 * custom evaluators, all edited) can page once.
 */
function createNoScoresAlarm(
  scope: Construct,
  evaluation: {
    readonly name: string;
    readonly props: OnlineEvaluationProps;
    readonly agent: EvaluatedAgent;
    readonly windowHours: number;
  },
  context: {
    readonly settings: EvaluationAlarmSettings;
    readonly evaluators?: NamedEvaluatorFields;
    readonly deployed: Map<string, DeployedEvaluator>;
    readonly naming: IMdaaResourceNaming;
  },
): void {
  const { settings } = context;
  const metricNames = watchedScoreMetrics(scope, evaluation, context);
  const ids = evaluationAlarmIds(evaluation.name);
  const alarmName = context.naming.withResourceType(MdaaResourceType.CLOUDWATCH_ALARM).resourceName(ids.alarmName, 255);
  if (settings.alarmNamePattern) {
    validateAlarmNameMatchesPattern(alarmName, settings.alarmNamePattern);
  }
  const warmUpMinutes = Math.min(evaluation.windowHours * 60, ALARM_MAX_WARM_UP_MINUTES);
  new MdaaAlarm(scope, ids.constructId, {
    naming: context.naming,
    alarmName,
    alarmDescription:
      `Online evaluation ${evaluation.name} published no score in the last ${hoursText(evaluation.windowHours)}. ` +
      'It may have been stopped or lost access to the agent log group, or no session was sampled. A detective ' +
      'control that produces no scores detects nothing. The alarm was silent for the first ' +
      `${hoursText(warmUpMinutes / 60)} after it was created.`,
    metrics: scoresPerHourQueries(metricNames, evaluation.agent.serviceName),
    threshold: 1,
    comparisonOperator: 'LessThanThreshold',
    evaluationPeriods: evaluation.windowHours,
    datapointsToAlarm: evaluation.windowHours,
    treatMissingData: 'breaching',
    // With no data at all the alarm breaches at once, so a fresh deploy would page; wait the whole period,
    // because FILL may supply a datapoint that would end an early-ending warm-up straight away.
    warmUp: { minutes: warmUpMinutes, waitForFullPeriod: true },
    alarmActions: [settings.alarmTopicArn],
  });
}

/** A key identifying the agent an online evaluation reads, as configured. */
function agentKey(agent: AgentFields): string {
  return agent.harness
    ? `harness ${agent.harness}`
    : `runtime ${agent.runtime?.id ?? ''} endpoint ${agent.runtime?.endpoint ?? DEFAULT_ENDPOINT}`;
}

/**
 * Warns when online evaluations with an alarm on it score the same agent with the same evaluator. The
 * alarms read score metrics by evaluator and the agent's service name only, so they share a metric: one
 * evaluation's scores keep another's no-scores alarm OK, and reach every score alarm on that evaluator.
 */
function warnOverlappingEvaluations(scope: Construct, context: EvaluationsContext): void {
  const shared = new Map<string, { readonly ref: string; readonly names: string[]; alarmed: boolean }>();
  Object.entries(context.onlineEvaluations ?? {}).forEach(([name, evaluation]) => {
    evaluation.evaluators
      .filter(ref => !publishesNoScore(ref, context.evaluators))
      .forEach(ref => {
        const key = `${agentKey(evaluation.agent)} evaluator ${ref}`;
        const entry = shared.get(key) ?? { ref, names: [], alarmed: false };
        entry.names.push(name);
        entry.alarmed =
          entry.alarmed || noScoresAlarmEnabled(evaluation) || ownEntry(evaluation.scoreAlarms, ref) !== undefined;
        shared.set(key, entry);
      });
  });
  shared.forEach(({ ref, names, alarmed }) => {
    if (names.length > 1 && alarmed) {
      const evaluationList = names.map(name => `'${name}'`).join(', ');
      Annotations.of(scope).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-evaluation:evaluationsShareScoreMetric',
        `Online evaluations ${evaluationList} score the same agent with ${ref}, so ` +
          "they publish one metric: each one's scores keep the others' no-scores alarms OK and reach their score alarms.",
      );
    }
  });
}

// ---------------------------------------------------------------------------------------------------
// Online evaluations
// ---------------------------------------------------------------------------------------------------

/** The evaluator ids, and the hash input that names the config after its evaluator set. */
function resolveEvaluatorRefs(
  refs: string[],
  deployed: Map<string, DeployedEvaluator>,
): { readonly ids: string[]; readonly evaluators: DeployedEvaluator[]; readonly identity: string[] } {
  const evaluators: DeployedEvaluator[] = [];
  const ids: string[] = [];
  const identity: string[] = [];
  refs.forEach(ref => {
    const custom = ref.startsWith(CONFIG_REF_PREFIX)
      ? deployed.get(ref.substring(CONFIG_REF_PREFIX.length))
      : undefined;
    if (custom) {
      evaluators.push(custom);
      ids.push(custom.evaluator.attrEvaluatorId);
      identity.push(custom.deployedName);
    } else {
      ids.push(ref);
      identity.push(ref);
    }
  });
  return { ids, evaluators, identity: [...identity].sort(compareStrings) };
}

/**
 * Creates one online evaluation: its execution role, the `AWS::BedrockAgentCore::OnlineEvaluationConfig`
 * writing results back to the agent's own log group, its SSM outputs and score alarms.
 *
 * The deployed name carries a hash of the evaluator set. AWS documents an enabled config's evaluator list
 * both as updatable and as locked until the config is disabled, so a changed set replaces the config:
 * CloudFormation creates the new one, then deletes the old config before the evaluator it locked.
 */
function createOnlineEvaluation(
  scope: Construct,
  evaluation: { readonly name: string; readonly props: OnlineEvaluationProps },
  context: EvaluationsContext & { readonly deployed: Map<string, DeployedEvaluator> },
): void {
  const { name, props } = evaluation;
  const agent = resolveEvaluatedAgent(scope, props.agent, context);
  const refs = resolveEvaluatorRefs(props.evaluators, context.deployed);
  const { role, policy } = createExecutionRole(scope, { name, agent, evaluators: refs.evaluators }, context.naming);
  const config = new bedrockagentcore.CfnOnlineEvaluationConfig(scope, onlineEvaluationConstructIds(name).config, {
    onlineEvaluationConfigName: hashedAgentCoreName(context.naming, {
      type: MdaaResourceType.BEDROCK_AGENTCORE_ONLINE_EVALUATION,
      name,
      hash: configHash(refs.identity),
    }),
    description: props.description,
    evaluationExecutionRoleArn: role.roleArn,
    dataSourceConfig: { cloudWatchLogs: { logGroupNames: [agent.logGroupName], serviceNames: [agent.serviceName] } },
    evaluators: refs.ids.map(evaluatorId => ({ evaluatorId })),
    rule: {
      samplingConfig: { samplingPercentage: props.samplingPercentage },
      sessionConfig: props.sessionTimeoutMinutes ? { sessionTimeoutMinutes: props.sessionTimeoutMinutes } : undefined,
    },
    // Results go back into the agent's log group, which already carries its CMK, retention and PII masking.
    outputConfig: { cloudWatchConfig: { resultDestination: 'SOURCE_LOG_GROUP' } },
    executionStatus: 'ENABLED',
  });
  // The policy attaches from the policy side, which creates no implicit dependency.
  config.node.addDependency(policy);
  [
    { name: 'id', value: config.attrOnlineEvaluationConfigId },
    { name: 'arn', value: config.attrOnlineEvaluationConfigArn },
  ].forEach(
    output =>
      new MdaaParamAndOutput(scope, {
        naming: context.naming,
        resourceType: 'onlineEvaluation',
        resourceId: name,
        ...output,
      }),
  );
  createScoreAlarms(scope, { name, props, agent }, { ...context, settings: context.alarmSettings });
  if (context.alarmSettings && noScoresAlarmEnabled(props)) {
    createNoScoresAlarm(
      scope,
      { name, props, agent, windowHours: props.noScoresAlarm?.windowHours ?? DEFAULT_NO_SCORES_WINDOW_HOURS },
      { ...context, settings: context.alarmSettings },
    );
  }
}

/**
 * Deploys AgentCore Evaluations: one `AWS::BedrockAgentCore::Evaluator` per custom evaluator, and per
 * online evaluation an `AWS::BedrockAgentCore::OnlineEvaluationConfig`, an execution role scoped to the
 * evaluated agent's own log group, its score alarms and its no-scores alarm. Results are written back to
 * the agent's log group, which already carries its CMK, retention and PII masking. LLM-judge evaluators
 * are encrypted with the given key.
 *
 * Every evaluator and the online evaluations that lock it live in this one construct, and so one stack,
 * which is what lets an evaluator change replace both in an order the service accepts: evaluator and
 * online evaluation names carry a hash of their configuration, so an edit creates new ones instead of
 * updating an evaluator an enabled online evaluation has locked.
 *
 * @throws Error naming the offending key for any value CloudFormation or the service would reject, or
 *         that would deploy into an evaluation or alarm that silently never works
 */
export class BedrockAgentcoreEvaluationL3Construct extends MdaaL3Construct {
  protected readonly props: BedrockAgentcoreEvaluationL3ConstructProps;

  constructor(scope: Construct, id: string, props: BedrockAgentcoreEvaluationL3ConstructProps) {
    super(scope, id, props);
    this.props = props;
    // The exclusive pairs are unions in the props; the functions below read them widened, so a config
    // that sets neither or both branches is still rejected here.
    const context: EvaluationsContext = {
      evaluators: props.evaluators,
      onlineEvaluations: props.onlineEvaluations,
      kmsKey: props.kmsKey,
      naming: props.naming,
      harnesses: props.harnesses ?? {},
      alarmSettings: props.alarmSettings,
    };
    validateEvaluations(this, context);
    warnOverlappingEvaluations(this, context);
    const deployed = createEvaluators(this, context);
    Object.entries(context.onlineEvaluations ?? {}).forEach(([name, evaluation]) =>
      createOnlineEvaluation(this, { name, props: evaluation }, { ...context, deployed }),
    );
  }
}
