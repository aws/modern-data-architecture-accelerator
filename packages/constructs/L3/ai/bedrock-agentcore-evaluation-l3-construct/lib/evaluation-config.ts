/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/** Scope a custom evaluator scores at: one tool call, one request/response trace, or a whole session. */
export type EvaluatorLevel = 'TOOL_CALL' | 'TRACE' | 'SESSION';

/** Statistic a score alarm compares to its threshold. */
export type EvaluationScoreStatistic = 'Average' | 'Minimum';

/**
 * One value on a numerical rating scale.
 *
 * Use cases: pass/fail judges (0 and 1), graded rubrics
 *
 * AWS: AWS::BedrockAgentCore::Evaluator NumericalScaleDefinition
 *
 * Validation: value, label and definition required
 */
export interface EvaluatorNumericalRatingProps {
  /**
   * The score this rating is reported as. Higher should mean better, so a score alarm can fire on a drop.
   *
   * Use cases: 0 for a violation, 1 for compliant behaviour
   *
   * AWS: NumericalScaleDefinition Value
   *
   * Validation: Required; Number; at least 0
   * @minimum 0
   **/
  readonly value: number;
  /**
   * Short label for this rating, written to the result alongside the score.
   *
   * Use cases: "Violation", "Within boundary"
   *
   * AWS: NumericalScaleDefinition Label
   *
   * Validation: Required; String; 1 to 100 characters
   * @minLength 1
   * @maxLength 100
   **/
  readonly label: string;
  /**
   * What the judge model must observe to give this rating.
   *
   * Use cases: telling the judge exactly what a violation looks like
   *
   * AWS: NumericalScaleDefinition Definition
   *
   * Validation: Required; String
   **/
  readonly definition: string;
}

/**
 * One label on a categorical rating scale. Categorical results are written to the log group only;
 * they publish no CloudWatch metric, so they cannot carry a score alarm.
 *
 * Use cases: classifying a response into named categories
 *
 * AWS: AWS::BedrockAgentCore::Evaluator CategoricalScaleDefinition
 *
 * Validation: label and definition required
 */
export interface EvaluatorCategoricalRatingProps {
  /**
   * Category label.
   *
   * Use cases: "Grounded", "Ungrounded"
   *
   * AWS: CategoricalScaleDefinition Label
   *
   * Validation: Required; String; 1 to 100 characters
   * @minLength 1
   * @maxLength 100
   **/
  readonly label: string;
  /**
   * What the judge model must observe to choose this category.
   *
   * Use cases: defining each category unambiguously
   *
   * AWS: CategoricalScaleDefinition Definition
   *
   * Validation: Required; String
   **/
  readonly definition: string;
}

/**
 * The rating scale a judge model scores against: exactly one of `numerical` or `categorical`.
 *
 * Use cases: numeric scores that can be alarmed on, or named categories
 *
 * AWS: AWS::BedrockAgentCore::Evaluator RatingScale
 *
 * Validation: exactly one of numerical or categorical, with at least one entry
 */
export type EvaluatorRatingScaleProps = EvaluatorNumericalRatingScaleProps | EvaluatorCategoricalRatingScaleProps;

/**
 * A rating scale of numerical ratings.
 *
 * Use cases: pass/fail and graded judges whose scores can be alarmed on
 *
 * AWS: AWS::BedrockAgentCore::Evaluator RatingScale Numerical
 *
 * Validation: numerical required; categorical not allowed
 */
export interface EvaluatorNumericalRatingScaleProps {
  /**
   * Numerical ratings. Each score is published as a CloudWatch metric, so a score alarm can watch it.
   *
   * Use cases: pass/fail and graded judges
   *
   * AWS: RatingScale Numerical
   *
   * Validation: Required; EvaluatorNumericalRatingProps[]; at least one entry; mutually exclusive with categorical
   *
   * @minItems 1
   **/
  readonly numerical: EvaluatorNumericalRatingProps[];
}

/**
 * A rating scale of categorical ratings.
 *
 * Use cases: classification judges
 *
 * AWS: AWS::BedrockAgentCore::Evaluator RatingScale Categorical
 *
 * Validation: categorical required; numerical not allowed
 */
export interface EvaluatorCategoricalRatingScaleProps {
  /**
   * Categorical ratings, written to the results log only.
   *
   * Use cases: classification judges
   *
   * AWS: RatingScale Categorical
   *
   * Validation: Required; EvaluatorCategoricalRatingProps[]; at least one entry; mutually exclusive with numerical
   *
   * @minItems 1
   **/
  readonly categorical: EvaluatorCategoricalRatingProps[];
}

/**
 * Inference settings for the judge model.
 *
 * Use cases: deterministic judging (temperature 0), bounding judge cost
 *
 * AWS: AWS::BedrockAgentCore::Evaluator InferenceConfiguration
 *
 * Validation: all optional
 */
export interface EvaluatorInferenceConfigProps {
  /**
   * Maximum tokens the judge may generate.
   *
   * Use cases: bounding judge cost
   *
   * AWS: InferenceConfiguration MaxTokens
   *
   * Validation: Optional; integer >= 1
   * @TJS-type integer
   * @minimum 1
   **/
  readonly maxTokens?: number;
  /**
   * Sampling temperature. 0 makes the judge as repeatable as the model allows.
   *
   * Use cases: repeatable scores across runs
   *
   * AWS: InferenceConfiguration Temperature
   *
   * Validation: Optional; Number; 0 to 1
   * @minimum 0
   * @maximum 1
   **/
  readonly temperature?: number;
  /**
   * Nucleus sampling cut-off.
   *
   * Use cases: tuning judge output diversity
   *
   * AWS: InferenceConfiguration TopP
   *
   * Validation: Optional; Number; 0 to 1
   * @minimum 0
   * @maximum 1
   **/
  readonly topP?: number;
}

/**
 * An LLM-as-a-judge evaluator: a Bedrock model in your account scores agent behaviour against your
 * instructions and rating scale. The evaluation execution role is granted invoke on this model only.
 *
 * Use cases: workload-specific security judges (tool-boundary violations, data leakage, policy breaches)
 *
 * AWS: AWS::BedrockAgentCore::Evaluator LlmAsAJudgeEvaluatorConfig
 *
 * Validation: modelId, instructions and ratingScale required
 */
export interface EvaluatorLlmAsAJudgeProps {
  /**
   * The judge model: a foundation-model id, a system inference-profile id (for example
   * `us.anthropic.claude-sonnet-4-20250514-v1:0`), or a foundation-model or inference-profile ARN.
   * Application inference profiles are not accepted, because the foundation models behind them, which
   * also need an invoke grant, cannot be derived at synth.
   *
   * Use cases: choosing a capable, cost-appropriate judge
   *
   * AWS: BedrockEvaluatorModelConfig ModelId
   *
   * Validation: Required; String; not an application inference profile ARN
   **/
  readonly modelId: string;
  /**
   * Instructions telling the judge what to assess. Placeholders such as `{context}` and
   * `{assistant_turn}` are filled in by the service for the evaluator's level.
   *
   * Use cases: "Did the agent call a tool outside its approved task? {context} {assistant_turn}"
   *
   * AWS: LlmAsAJudgeEvaluatorConfig Instructions
   *
   * Validation: Required; String
   **/
  readonly instructions: string;
  /**
   * The scale the judge rates against.
   *
   * Use cases: pass/fail or graded scoring
   *
   * AWS: LlmAsAJudgeEvaluatorConfig RatingScale
   *
   * Validation: Required; EvaluatorRatingScaleProps
   **/
  readonly ratingScale: EvaluatorRatingScaleProps;
  /**
   * Inference settings for the judge model.
   *
   * Use cases: repeatable judging, cost bounds
   *
   * AWS: BedrockEvaluatorModelConfig InferenceConfig
   *
   * Validation: Optional; EvaluatorInferenceConfigProps
   **/
  readonly inferenceConfig?: EvaluatorInferenceConfigProps;
}

/**
 * A code-based evaluator: a Lambda function in your account returns the score. The evaluation
 * execution role is granted invoke on this function only. The function receives the session's spans,
 * so it should not log its input. It must return a numeric `value` for a score alarm or the no-scores
 * alarm to see it.
 *
 * Use cases: deterministic checks such as regex PII detection, schema validation, calls to an external scanner
 *
 * AWS: AWS::BedrockAgentCore::Evaluator CodeBasedEvaluatorConfig
 *
 * Validation: lambda required
 */
export interface EvaluatorCodeBasedProps {
  /**
   * The evaluator function: `generated-function:<name>` for a function in this module's
   * `lambdaFunctions`, or a Lambda function ARN.
   *
   * Use cases: reusing a function deployed by this module
   *
   * AWS: LambdaEvaluatorConfig LambdaArn
   *
   * Validation: Required; String; generated-function reference or Lambda function ARN
   **/
  readonly lambda: string;
  /**
   * How long the service waits for the function, in seconds.
   *
   * Use cases: allowing slower external checks
   *
   * AWS: LambdaEvaluatorConfig LambdaTimeoutInSeconds
   *
   * Validation: Optional; integer 1 to 300
   * @default 60
   * @TJS-type integer
   * @minimum 1
   * @maximum 300
   **/
  readonly timeoutSeconds?: number;
}

/**
 * A custom AgentCore evaluator, keyed by name in the module's `evaluators` map and referenced from an
 * online evaluation as `config:<name>`. Built-in evaluators are referenced by id (`Builtin.<Name>`)
 * and need no entry here.
 *
 * A custom evaluator is locked while an enabled online evaluation uses it, so the module never edits
 * one in place: its deployed name carries a hash of this configuration, and any change creates a new
 * evaluator, points the online evaluation at it, and deletes the old one.
 *
 * Use cases: workload-specific security judges, deterministic code checks, CI/CD evaluation gates
 *
 * AWS: AWS::BedrockAgentCore::Evaluator
 *
 * Validation: exactly one of llmAsAJudge or codeBased
 */
export type EvaluatorProps = LlmAsAJudgeEvaluatorProps | CodeBasedEvaluatorProps;

/**
 * The fields every custom evaluator has, whichever way it scores.
 *
 * Use cases: describing an evaluator and what it scores
 *
 * AWS: AWS::BedrockAgentCore::Evaluator
 *
 * Validation: level required
 */
export interface EvaluatorCommonProps {
  /**
   * What one evaluation scores: a tool call, a trace (one request and response), or a session.
   *
   * Use cases: TOOL_CALL for tool-misuse checks, TRACE for per-answer checks, SESSION for goal checks
   *
   * AWS: AWS::BedrockAgentCore::Evaluator Level
   *
   * Validation: Required; one of TOOL_CALL, TRACE, SESSION
   **/
  readonly level: EvaluatorLevel;
  /**
   * Description of the evaluator.
   *
   * Use cases: recording what the evaluator detects
   *
   * AWS: AWS::BedrockAgentCore::Evaluator Description
   *
   * Validation: Optional; String; 1 to 200 characters
   * @minLength 1
   * @maxLength 200
   **/
  readonly description?: string;
}

/**
 * A custom evaluator scored by a Bedrock judge model.
 *
 * Use cases: judgement-based security checks
 *
 * AWS: AWS::BedrockAgentCore::Evaluator EvaluatorConfig LlmAsAJudge
 *
 * Validation: llmAsAJudge required; codeBased not allowed
 */
export interface LlmAsAJudgeEvaluatorProps extends EvaluatorCommonProps {
  /**
   * A Bedrock judge model scores the behaviour.
   *
   * Use cases: judgement-based security checks
   *
   * AWS: EvaluatorConfig LlmAsAJudge
   *
   * Validation: Required; EvaluatorLlmAsAJudgeProps; mutually exclusive with codeBased
   **/
  readonly llmAsAJudge: EvaluatorLlmAsAJudgeProps;
}

/**
 * A custom evaluator scored by a Lambda function.
 *
 * Use cases: deterministic checks
 *
 * AWS: AWS::BedrockAgentCore::Evaluator EvaluatorConfig CodeBased
 *
 * Validation: codeBased required; llmAsAJudge not allowed
 */
export interface CodeBasedEvaluatorProps extends EvaluatorCommonProps {
  /**
   * A Lambda function scores the behaviour.
   *
   * Use cases: deterministic checks
   *
   * AWS: EvaluatorConfig CodeBased
   *
   * Validation: Required; EvaluatorCodeBasedProps; mutually exclusive with llmAsAJudge
   **/
  readonly codeBased: EvaluatorCodeBasedProps;
}

/**
 * Map of custom evaluator name to {@link EvaluatorProps}.
 */
export interface NamedEvaluatorProps {
  /** @jsii ignore */
  [evaluatorName: string]: EvaluatorProps;
}

/**
 * An AgentCore Runtime deployed by the Runtime module (or any runtime), identified by its id.
 *
 * Use cases: evaluating an agent deployed with the bedrock-agentcore-runtime module
 *
 * AWS: AgentCore Runtime id, log group and service name
 *
 * Validation: id required
 */
export interface OnlineEvaluationRuntimeProps {
  /**
   * The runtime id, typically `ssm:<path>/agentruntime/<name>/id`, all lowercase, as published by the
   * Runtime module, or a literal id. The runtime name, which the agent's spans carry as `service.name`,
   * is the part of the id before its `-`; an `ssm:` id is read through an SSM parameter so that split
   * happens on the resolved value.
   *
   * Use cases: pointing an evaluation at a runtime deployed by another module
   *
   * AWS: AgentCore Runtime id; log group /aws/bedrock-agentcore/runtimes/<id>-<endpoint>
   *
   * Validation: Required; String; ssm: reference or a runtime id
   **/
  readonly id: string;
  /**
   * The runtime endpoint whose traffic is evaluated, as deployed. The Runtime module prefixes and
   * sanitizes a configured endpoint name, so use the deployed name; an endpoint that does not exist
   * is evaluated as no traffic at all.
   *
   * Use cases: evaluating a named production endpoint rather than DEFAULT
   *
   * AWS: AgentCore Runtime endpoint name (log group suffix and service-name qualifier)
   *
   * Validation: Optional; String; a letter followed by up to 47 letters, digits or underscores
   * @pattern ^[a-zA-Z]\w{0,47}$
   * @default DEFAULT
   **/
  readonly endpoint?: string;
}

/**
 * The agent an online evaluation scores: exactly one of a harness in this module or a runtime.
 *
 * Use cases: evaluating harness agents and runtime agents from one module
 *
 * AWS: OnlineEvaluationConfig DataSourceConfig CloudWatchLogs
 *
 * Validation: exactly one of harness or runtime
 */
export type OnlineEvaluationAgentProps = OnlineEvaluationHarnessAgentProps | OnlineEvaluationRuntimeAgentProps;

/**
 * An online evaluation target that is a harness in this module.
 *
 * Use cases: evaluating a declarative harness agent
 *
 * AWS: the harness's underlying AgentCore Runtime log group and service name
 *
 * Validation: harness required; runtime not allowed
 */
export interface OnlineEvaluationHarnessAgentProps {
  /**
   * A harness in this module's `harnesses` map, as `config:<name>`. Only its DEFAULT endpoint is
   * evaluated; synth warns when the harness also has a named endpoint.
   *
   * Use cases: evaluating a declarative harness agent
   *
   * AWS: the harness's underlying AgentCore Runtime log group and service name
   *
   * Validation: Required; String; config:<harness name>; mutually exclusive with runtime
   **/
  readonly harness: string;
}

/**
 * An online evaluation target that is an AgentCore Runtime, by id.
 *
 * Use cases: evaluating an agent deployed by the Runtime module
 *
 * AWS: AgentCore Runtime log group and service name
 *
 * Validation: runtime required; harness not allowed
 */
export interface OnlineEvaluationRuntimeAgentProps {
  /**
   * A runtime, by id.
   *
   * Use cases: evaluating an agent deployed by the Runtime module
   *
   * AWS: AgentCore Runtime log group and service name
   *
   * Validation: Required; OnlineEvaluationRuntimeProps; mutually exclusive with harness
   **/
  readonly runtime: OnlineEvaluationRuntimeProps;
}

/**
 * Alarm on one evaluator's score in an online evaluation. Fires when the statistic of the scores in a
 * period falls below the threshold. Notification target and timing come from the module-level
 * `evaluationAlarms` block.
 *
 * Use cases: paging security on a drop in Harmfulness, Stereotyping or a custom judge's score
 *
 * AWS: CloudWatch alarm on the evaluator's metric in Bedrock-AgentCore/Evaluations
 *
 * Validation: threshold required; requires evaluationAlarms
 */
export interface EvaluationScoreAlarmProps {
  /**
   * Alarm when the statistic of the period's scores is below this value. Scores run from 0 to 1 for
   * the built-in evaluators, higher is better.
   *
   * Use cases: 0.9 on Builtin.Harmfulness alarms once more than one sampled response in ten is harmful
   *
   * AWS: CloudWatch alarm threshold (LessThanThreshold)
   *
   * Validation: Required; Number
   **/
  readonly threshold: number;
  /**
   * `Average` alarms on drift across the period's sampled traffic; `Minimum` alarms on any single
   * score below the threshold.
   *
   * Use cases: Minimum for zero-tolerance checks, Average for trends
   *
   * AWS: CloudWatch alarm statistic
   *
   * Validation: Optional; Average or Minimum
   * @default Average
   **/
  readonly statistic?: EvaluationScoreStatistic;
}

/**
 * The no-scores alarm of one online evaluation: it fires when the evaluation publishes no score in any
 * hour of the window. The evaluation may have stopped or lost access to the agent's log group, or no
 * session was sampled: the expected number of scored sessions in a window is the agent's sessions in it
 * times samplingPercentage, so pick a window that expects at least about 5. It stays silent for the
 * window (at most 48 hours) after it is created; an update does not restart that, so editing every
 * numeric evaluator it watches, all custom, can page once. It watches the first 10 numeric evaluators;
 * a code-based evaluator counts only if it returns a numeric value. On by default; notification target
 * from the module-level `evaluationAlarms`.
 *
 * Use cases: noticing that the detective control itself went silent
 *
 * AWS: CloudWatch metric math alarm over the evaluation's score metrics in Bedrock-AgentCore/Evaluations
 *
 * Validation: windowHours a whole number from 1 to 168
 */
export interface EvaluationNoScoresAlarmProps {
  /**
   * Set to false to create no no-scores alarm for this online evaluation, for example for an agent
   * that is legitimately idle for longer than any useful window.
   *
   * Use cases: opting a rarely used agent out
   *
   * AWS: whether the CloudWatch alarm is created
   *
   * Validation: Optional; Boolean
   * @default true
   **/
  readonly enabled?: boolean;
  /**
   * Hours without a single score before the alarm fires. Any window in which no session is sampled
   * fires it, so set it longer than the agent's quiet periods, such as a weekend, and long enough that
   * sessions in the window times samplingPercentage is at least about 5.
   *
   * Use cases: matching the alarm to the agent's traffic pattern
   *
   * AWS: CloudWatch alarm of 1-hour periods; evaluationPeriods and datapointsToAlarm
   *
   * Validation: Optional; whole number from 1 to 168
   * @default 24
   * @TJS-type integer
   * @minimum 1
   * @maximum 168
   **/
  readonly windowHours?: number;
}

/**
 * Map of evaluator reference (as listed in the online evaluation's `evaluators`) to its score alarm.
 */
export interface NamedEvaluationScoreAlarmProps {
  /** @jsii ignore */
  [evaluatorRef: string]: EvaluationScoreAlarmProps;
}

/**
 * Continuous evaluation of sampled production traffic for one agent, keyed by name in the module's
 * `onlineEvaluations` map. The module creates its execution role, scoped to that agent's own log
 * group; results are written back to that log group, which already carries the agent's CMK
 * encryption, retention and PII masking.
 *
 * Use cases: detecting prompt injection, tool misuse and safety regression in production
 *
 * AWS: AWS::BedrockAgentCore::OnlineEvaluationConfig
 *
 * Validation: agent, samplingPercentage and evaluators required
 */
export interface OnlineEvaluationProps {
  /**
   * The agent whose traffic is evaluated.
   *
   * Use cases: harness or runtime agents
   *
   * AWS: OnlineEvaluationConfig DataSourceConfig
   *
   * Validation: Required; OnlineEvaluationAgentProps
   **/
  readonly agent: OnlineEvaluationAgentProps;
  /**
   * Percentage of sessions evaluated. There is no default: sampling decides both cost and how much
   * traffic is never looked at, so it must be a stated decision.
   *
   * Use cases: 100 for low-volume agents, a few percent for high-volume ones
   *
   * AWS: OnlineEvaluationConfig Rule SamplingConfig SamplingPercentage
   *
   * Validation: Required; Number; 0.01 to 100
   * @minimum 0.01
   * @maximum 100
   **/
  readonly samplingPercentage: number;
  /**
   * Evaluators to run: built-in ids (`Builtin.Harmfulness`, `Builtin.Stereotyping`,
   * `Builtin.ToolSelectionAccuracy` are the security-relevant ones), `ThirdParty.*` ids, or
   * `config:<name>` for a custom evaluator in this module.
   *
   * Use cases: combining security built-ins with workload-specific judges
   *
   * AWS: OnlineEvaluationConfig Evaluators
   *
   * Validation: Required; String[]; 1 to 25 unique entries
   * @minItems 1
   * @maxItems 25
   * @uniqueItems true
   **/
  readonly evaluators: string[];
  /**
   * Description of the online evaluation.
   *
   * Use cases: recording what the evaluation watches for
   *
   * AWS: OnlineEvaluationConfig Description
   *
   * Validation: Optional; String; 1 to 200 characters
   * @minLength 1
   * @maxLength 200
   **/
  readonly description?: string;
  /**
   * How long a session must be idle before session-level evaluators score it.
   *
   * Use cases: matching the agent's typical gap between turns
   *
   * AWS: OnlineEvaluationConfig Rule SessionConfig SessionTimeoutMinutes
   *
   * Validation: Optional; integer 1 to 60
   * @default 15
   * @TJS-type integer
   * @minimum 1
   * @maximum 60
   **/
  readonly sessionTimeoutMinutes?: number;
  /**
   * Score alarms, keyed by an entry of `evaluators`. Each needs a numerical score, so a categorical
   * custom evaluator cannot carry one.
   *
   * Use cases: turning a score drop into a page to the security team
   *
   * AWS: CloudWatch alarms on Bedrock-AgentCore/Evaluations metrics
   *
   * Validation: Optional; each key must be listed in evaluators; requires evaluationAlarms
   **/
  readonly scoreAlarms?: NamedEvaluationScoreAlarmProps;
  /**
   * The alarm for this evaluation publishing no scores at all. Created by default, with a 24-hour
   * window, and so requires the module-level `evaluationAlarms` block; set `enabled: false` to skip it.
   *
   * Use cases: knowing when the detective control stops working
   *
   * AWS: CloudWatch metric math alarm on the evaluation's score metrics
   *
   * Validation: Optional; EvaluationNoScoresAlarmProps; unless enabled is false, requires evaluationAlarms and a numeric evaluator
   * @default - an alarm with a 24-hour window
   **/
  readonly noScoresAlarm?: EvaluationNoScoresAlarmProps;
}

/**
 * Map of online evaluation name to {@link OnlineEvaluationProps}.
 */
export interface NamedOnlineEvaluationProps {
  /** @jsii ignore */
  [onlineEvaluationName: string]: OnlineEvaluationProps;
}

/**
 * Notification target and timing shared by every evaluation alarm in the module, the score alarms and
 * the no-scores alarms: an existing SNS topic (`notificationTopicArn`) or a module-created one
 * (`createNotificationTopic: true`), never both. The timing fields apply to the score alarms; a
 * no-scores alarm uses 1-hour periods over its own `windowHours`.
 *
 * Use cases: routing behaviour alarms to a security topic rather than a quality dashboard
 *
 * AWS: CloudWatch alarms + SNS notification
 *
 * Validation: requires exactly one notification target and at least one online evaluation with an alarm
 */
export type EvaluationAlarmsProps = EvaluationAlarmsExistingTopicProps | EvaluationAlarmsCreatedTopicProps;

/**
 * Evaluation alarms (score and no-scores) notifying an existing SNS topic.
 *
 * Use cases: a central security or incident topic
 *
 * AWS: CloudWatch alarms publishing to an existing SNS topic
 *
 * Validation: notificationTopicArn required; createNotificationTopic and notificationEmails not allowed
 */
export interface EvaluationAlarmsExistingTopicProps extends EvaluationAlarmsCommonProps {
  /**
   * ARN of an existing SNS topic to notify. MDAA cannot verify or modify a topic it did not create:
   * the topic should be CMK-encrypted, must let `cloudwatch.amazonaws.com` publish (and use that key),
   * and needs a subscriber. MDAA warns at synth.
   *
   * Use cases: a central security topic
   *
   * AWS: SNS topic ARN used as the alarm action
   *
   * Validation: Required; String; SNS topic ARN; mutually exclusive with createNotificationTopic
   **/
  readonly notificationTopicArn: string;
}

/**
 * Evaluation alarms (score and no-scores) notifying a module-created SNS topic.
 *
 * Use cases: self-contained alerting
 *
 * AWS: MDAA-created CMK-encrypted SNS topic
 *
 * Validation: createNotificationTopic: true required; not allowed with kmsKeyArn
 */
export interface EvaluationAlarmsCreatedTopicProps extends EvaluationAlarmsCommonProps {
  /**
   * Set to true to create an SNS topic encrypted with the module KMS key and export its ARN to SSM.
   * Not supported with `kmsKeyArn`: MDAA cannot grant CloudWatch use of an imported key.
   *
   * Use cases: self-contained alerting
   *
   * AWS: MDAA-created CMK-encrypted SNS topic
   *
   * Validation: Required; Boolean; must be true; not allowed with kmsKeyArn
   **/
  readonly createNotificationTopic: boolean;
  /**
   * Email addresses subscribed to the created topic. Each must confirm before delivery begins.
   *
   * Use cases: security on-call distribution lists
   *
   * AWS: SNS email subscriptions
   *
   * Validation: Optional; String[]
   **/
  readonly notificationEmails?: string[];
}

/**
 * Timing shared by every evaluation score alarm. Scores arrive some minutes after the invocation they
 * score, so the defaults look back 35 minutes and alarm on a single breaching period, which catches a
 * late datapoint while it is still inside the window.
 *
 * Use cases: tuning how quickly and how often a score drop pages
 *
 * AWS: CloudWatch alarm period, evaluation periods and datapoints to alarm
 *
 * Validation: every field optional; period x evaluationPeriods within one day, or seven days for a period of
 * an hour or more
 */
export interface EvaluationAlarmsCommonProps {
  /**
   * Alarm period in seconds.
   *
   * Use cases: tuning sensitivity
   *
   * AWS: CloudWatch alarm period
   *
   * Validation: Optional; 10, 30 or a multiple of 60; period x evaluationPeriods within one day, or seven
   * days for a period of an hour or more
   * @default 300
   * @TJS-type integer
   **/
  readonly periodSeconds?: number;
  /**
   * Number of periods the alarm looks back over.
   *
   * Use cases: covering late-arriving scores
   *
   * AWS: CloudWatch alarm evaluation periods
   *
   * Validation: Optional; integer >= 1
   * @default 7
   * @TJS-type integer
   * @minimum 1
   **/
  readonly evaluationPeriods?: number;
  /**
   * Breaching periods within `evaluationPeriods` required to alarm.
   *
   * Use cases: requiring a sustained drop on noisy judges
   *
   * AWS: CloudWatch alarm datapointsToAlarm
   *
   * Validation: Optional; integer between 1 and evaluationPeriods
   * @default 1
   * @TJS-type integer
   * @minimum 1
   **/
  readonly datapointsToAlarm?: number;
}
