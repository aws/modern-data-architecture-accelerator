/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAlarm } from '@aws-mdaa/cloudwatch-constructs';
import { MdaaConstructProps } from '@aws-mdaa/construct';
import { addSnsNotificationTarget, CLOUDTRAIL_API_CALL_DETAIL_TYPE, MdaaRule } from '@aws-mdaa/eventbridge-constructs';
import { MdaaRole } from '@aws-mdaa/iam-constructs';
import { Stack, Token } from 'aws-cdk-lib';
import { CfnRule, EventField, IRuleTarget, Match, RuleTargetInput } from 'aws-cdk-lib/aws-events';
import { ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { ITopic } from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { RuntimeContainment } from './containment';

/** Event sources the rule matches when `autoContain.eventSources` is omitted: regional services a working agent never calls. */
export const DEFAULT_AUTO_CONTAIN_EVENT_SOURCES = [
  'ec2.amazonaws.com',
  'cloudtrail.amazonaws.com',
  'guardduty.amazonaws.com',
];

/**
 * CloudTrail `errorCode` values for an authorization denial. IAM denials are recorded as `AccessDenied`,
 * verified against real records for the services `eventBridgeAlerts` was checked against. The others cover
 * services that keep a denial code of their own, such as EC2's `UnauthorizedOperation`. An extra value in an
 * OR list cannot narrow matching.
 */
export const AUTO_CONTAIN_ERROR_CODES = [
  'AccessDenied',
  'AccessDeniedException',
  'Client.UnauthorizedOperation',
  'UnauthorizedOperation',
];

/** Event sources CloudTrail records only in us-east-1, so a rule in any other Region never sees them. */
export const US_EAST_1_ONLY_EVENT_SOURCES = [
  'iam.amazonaws.com',
  'organizations.amazonaws.com',
  'cloudfront.amazonaws.com',
];

const US_EAST_1_ONLY = new Set(US_EAST_1_ONLY_EVENT_SOURCES);
const GLOBAL_EVENTS_REGION = 'us-east-1';
const EVENT_SOURCE_PATTERN = /^[a-z0-9.-]+\.amazonaws\.com$/;
const EVENT_SOURCES_CONFIG_PATH = 'containment.autoContain.eventSources';

/**
 * EventBridge reserves sources beginning with `aws.` for AWS services: no PutEvents call can set one. Matching
 * the prefix, rather than one source per service, keeps a forged CloudTrail-shaped event from starting `contain`
 * without deriving `source` from `eventSource`, which does not work for every service.
 * https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus-filtering.html
 */
const AWS_EVENT_SOURCE_PREFIX = 'aws.';

/**
 * Event sources whose first label is not the IAM service prefix of the actions they record. CloudWatch's
 * `cloudwatch:` actions, `PutMetricData` among them, are recorded under `monitoring.amazonaws.com`.
 */
const IAM_PREFIX_BY_EVENT_SOURCE_LABEL: { [label: string]: string } = { monitoring: 'cloudwatch' };

/** Also matches read-only management events, where most reconnaissance lands. */
const ALL_MANAGEMENT_EVENTS_STATE = 'ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS';

/**
 * Returns the event sources the auto-contain rule matches: the configured list, which replaces the
 * default, or the default when none is configured.
 *
 * @throws Error when the list is empty or an entry is not a `<service>.amazonaws.com` event source
 */
export function resolveAutoContainEventSources(eventSources?: string[]): string[] {
  if (eventSources === undefined) {
    return [...DEFAULT_AUTO_CONTAIN_EVENT_SOURCES];
  }
  if (eventSources.length === 0) {
    throw new Error(
      `${EVENT_SOURCES_CONFIG_PATH} must list at least one event source. Omit it for the default ` +
        `(${DEFAULT_AUTO_CONTAIN_EVENT_SOURCES.join(', ')}).`,
    );
  }
  const invalid = eventSources.filter(source => !EVENT_SOURCE_PATTERN.test(source));
  if (invalid.length > 0) {
    throw new Error(
      `${EVENT_SOURCES_CONFIG_PATH} entries must be CloudTrail event sources such as ec2.amazonaws.com; ` +
        `received ${invalid.map(source => JSON.stringify(source)).join(', ')}.`,
    );
  }
  return eventSources;
}

/** The most principals `aws:approve` accepts in its `Approvers` input. */
export const MAX_AUTO_CONTAIN_APPROVERS = 10;

/**
 * Rejects an `approvers` list `aws:approve` would refuse or the `contain` runbook would misread. An over-long
 * list would fail every automatic `contain` run at its approval step, mid-incident. An empty list is read as a
 * mistake, since omitting the property is how containment skips approval. The runbook drops blank entries, so
 * a list of only blank ones would contain without approval. Each approval must come from a different
 * principal, so a repeated entry counts once and could leave `minRequiredApprovals` impossible to meet.
 *
 * @throws Error when the list is set and is empty, longer than {@link MAX_AUTO_CONTAIN_APPROVERS}, or has a
 * blank or repeated entry
 */
export function validateAutoContainApprovers(approvers?: string[]): void {
  if (approvers === undefined) {
    return;
  }
  if (approvers.length === 0 || approvers.length > MAX_AUTO_CONTAIN_APPROVERS) {
    throw new Error(
      `containment.autoContain.approvers must list 1 to ${MAX_AUTO_CONTAIN_APPROVERS} principals, the most ` +
        `aws:approve accepts; received ${approvers.length}. Omit it to contain without approval.`,
    );
  }
  const named = approvers.map(approver => approver.trim());
  const blank = named.filter(approver => approver === '').length;
  if (blank > 0) {
    throw new Error(
      `containment.autoContain.approvers has ${blank} blank entry(ies). The contain runbook drops blank entries, ` +
        'so a list of only blank ones would contain without approval. Name each approver, or omit approvers to ' +
        'contain without approval.',
    );
  }
  const repeated = [...new Set(named.filter((approver, index) => named.indexOf(approver) !== index))];
  if (repeated.length > 0) {
    throw new Error(
      `containment.autoContain.approvers lists ${repeated.join(', ')} more than once. Each approval must come from ` +
        'a different principal, so a repeated entry counts once towards minRequiredApprovals. List each approver once.',
    );
  }
}

/** How many different principals an `approvers` list names, ignoring blank and repeated entries. */
function distinctApproverCount(approvers?: string[]): number {
  return new Set((approvers ?? []).map(approver => approver.trim()).filter(approver => approver !== '')).size;
}

/**
 * Rejects a `minRequiredApprovals` that `aws:approve` would refuse, which would fail every automatic `contain`
 * run at its approval step: more approvals than there are approvers, or a value that is not a positive integer.
 *
 * @throws Error naming both properties when the value cannot be met by the approvers listed
 */
export function validateAutoContainMinApprovals(approvers?: string[], minRequiredApprovals?: number): void {
  if (minRequiredApprovals === undefined) {
    return;
  }
  const approverCount = distinctApproverCount(approvers);
  if (Number.isInteger(minRequiredApprovals) && minRequiredApprovals >= 1 && minRequiredApprovals <= approverCount) {
    return;
  }
  throw new Error(
    `containment.autoContain.minRequiredApprovals is ${minRequiredApprovals}, but containment.autoContain.approvers ` +
      `names ${approverCount} different principal(s). It must be an integer from 1 to the number of approvers, ` +
      'each of whom approves once.',
  );
}

/**
 * Rejects event sources CloudTrail records only in us-east-1 when the rule is deployed in another Region,
 * where it would deploy cleanly and never match them.
 *
 * @returns the us-east-1-only sources in the list when the Region is unresolved at synth, so the caller can warn
 * @throws Error when the Region is resolved, is not us-east-1, and the list names one of those sources
 */
export function validateAutoContainRegion(eventSources: string[], region: string): string[] {
  const usEast1Only = eventSources.filter(source => US_EAST_1_ONLY.has(source));
  if (usEast1Only.length === 0 || region === GLOBAL_EVENTS_REGION) {
    return [];
  }
  if (Token.isUnresolved(region)) {
    return usEast1Only;
  }
  throw new Error(
    `${EVENT_SOURCES_CONFIG_PATH} lists ${usEast1Only.join(', ')}, which CloudTrail records only in ` +
      `${GLOBAL_EVENTS_REGION}, but this runtime deploys in ${region}, where the rule would never match them. ` +
      `Remove them, or list regional services instead.`,
  );
}

/**
 * Matches an IAM action's service prefix, which may use the `*` and `?` wildcards, against a service name.
 * IAM matches action names case-insensitively, so the comparison is too.
 */
function servicePrefixMatches(servicePrefix: string, service: string): boolean {
  const escaped = servicePrefix.replace(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
  const pattern = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${pattern}$`, 'i').test(service);
}

/** The IAM service prefix of the actions an event source records, such as `cloudwatch` for `monitoring.amazonaws.com`. */
function iamPrefixOfEventSource(eventSource: string): string {
  const [label] = eventSource.split('.');
  return IAM_PREFIX_BY_EVENT_SOURCE_LABEL[label] ?? label;
}

/**
 * Rejects event sources whose service the execution role is granted, by the module's own policy or by
 * `policies`. A call just outside that grant is denied and would contain a healthy agent. The service prefix of
 * each action, wildcards included, is matched against the IAM prefix of each event source; managed policies
 * attached through `policyArn` cannot be inspected at synth.
 *
 * @param eventSources - the effective list from {@link resolveAutoContainEventSources}
 * @param grantedActions - the actions of the execution role's `Allow` statements
 * @throws Error naming the overlapping action and event source
 */
export function validateAutoContainPolicyOverlap(eventSources: string[], grantedActions: string[]): void {
  for (const action of grantedActions) {
    const [servicePrefix] = action.split(':');
    const overlapping = eventSources.find(source =>
      servicePrefixMatches(servicePrefix, iamPrefixOfEventSource(source)),
    );
    if (overlapping) {
      throw new Error(
        `${EVENT_SOURCES_CONFIG_PATH} matches ${overlapping}, but the execution role is granted ${action}. A call ` +
          `just outside that grant is denied and would contain a healthy agent. Set ${EVENT_SOURCES_CONFIG_PATH} ` +
          `to a list without ${overlapping}.`,
      );
    }
  }
}

/** Inputs for {@link RuntimeAutoContainment}, resolved and validated by the runtime L3 construct. */
export interface RuntimeAutoContainmentProps extends MdaaConstructProps {
  /** Runtime name from config; keys the resource names. */
  readonly runtimeName: string;
  /** ARN of the execution role whose denied calls start `contain`, matched against `sessionIssuer.arn`. */
  readonly executionRoleArn: string;
  /** Event sources to match, from {@link resolveAutoContainEventSources}. */
  readonly eventSources: string[];
  /** Passed to `contain` as its `Approvers` input. */
  readonly approvers?: string[];
  /** Passed to `contain` as its `MinRequiredApprovals` input. */
  readonly minRequiredApprovals?: number;
  /** The runtime's containment runbooks; the rule starts its `contain` runbook with its responder policy. */
  readonly containment: RuntimeContainment;
  /**
   * The alarms topic, notified on each match so the containment, or the approval it waits for, reaches a
   * human, and by an alarm when the rule fails to start `contain`.
   */
  readonly notificationTopic?: ITopic;
}

/**
 * Starts a runtime's `contain` runbook when CloudTrail records its execution role being denied a call to a
 * listed service. A prompt-injected agent probing its permissions makes such calls; a working agent does not.
 * The rule passes `SkipIfContained`, so matches after containment change nothing and do not push the release
 * gate out, and with approvers, matches while an earlier match's run waits for approval change nothing either.
 */
export class RuntimeAutoContainment extends Construct {
  public readonly rule: MdaaRule;
  public readonly targetRole: MdaaRole;
  /** The role publishing matches to the alarms topic; undefined without a topic. */
  public readonly notificationRole?: MdaaRole;
  /** Alarm on the rule's failed invocations, such as a `contain` start refused; undefined without a topic. */
  public readonly failedInvocationsAlarm?: MdaaAlarm;
  private readonly props: RuntimeAutoContainmentProps;

  constructor(scope: Construct, id: string, props: RuntimeAutoContainmentProps) {
    super(scope, id);
    this.props = props;

    this.rule = new MdaaRule(this, 'Rule', {
      naming: props.naming,
      createParams: props.createParams,
      createOutputs: props.createOutputs,
      ruleName: `autocontain-${props.runtimeName}`,
      description: `Starts the contain runbook of Bedrock AgentCore Runtime ${props.runtimeName} when its execution role is denied a call to a listed service`,
      enabled: true,
      eventPattern: {
        source: Match.prefix(AWS_EVENT_SOURCE_PREFIX),
        detailType: [CLOUDTRAIL_API_CALL_DETAIL_TYPE],
        detail: {
          eventSource: props.eventSources,
          errorCode: AUTO_CONTAIN_ERROR_CODES,
          userIdentity: { sessionContext: { sessionIssuer: { arn: [props.executionRoleArn] } } },
        },
      },
    });
    const cfnRule = this.rule.node.defaultChild;
    if (!(cfnRule instanceof CfnRule)) {
      throw new TypeError('Internal error: MdaaRule has no CfnRule, so the auto-contain rule state cannot be set.');
    }
    // MdaaRule exposes only enabled/disabled; the default ENABLED state skips read-only management events.
    cfnRule.state = ALL_MANAGEMENT_EVENTS_STATE;

    this.targetRole = this.createTargetRole();
    this.rule.addTarget(this.containTarget());
    if (props.notificationTopic) {
      this.notificationRole = this.addNotificationTarget(props.notificationTopic);
      this.failedInvocationsAlarm = this.createFailedInvocationsAlarm(props.notificationTopic);
    }
  }

  /**
   * The role EventBridge assumes to start `contain`, holding the contain responder policy. Trusted only for
   * this rule, by an ARN built from the rule's name, since the rule references this role as its target.
   */
  private createTargetRole(): MdaaRole {
    return new MdaaRole(this, 'TargetRole', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      roleName: `agentcore-autocontain-${this.props.runtimeName}`,
      assumedBy: new ServicePrincipal('events.amazonaws.com', {
        conditions: {
          StringEquals: {
            'aws:SourceAccount': Stack.of(this).account,
            'aws:SourceArn': this.rule.ruleArnForTrustPolicy,
          },
        },
      }),
      description: `Lets the auto-contain rule of Bedrock AgentCore Runtime ${this.props.runtimeName} start its contain runbook`,
      managedPolicies: [this.props.containment.containResponderPolicy],
    });
  }

  /** The `contain` runbook's default version, started with `SkipIfContained` and any configured approvals. */
  private containTarget(): IRuleTarget {
    const arn = Stack.of(this).formatArn({
      service: 'ssm',
      resource: 'automation-definition',
      resourceName: `${this.props.containment.containRunbook.ref}:$DEFAULT`,
    });
    // Automation parameter values are lists of strings, as StartAutomationExecution takes them.
    const parameters: { [name: string]: string[] } = { SkipIfContained: ['true'] };
    if (this.props.approvers && this.props.approvers.length > 0) {
      parameters.Approvers = this.props.approvers;
      if (this.props.minRequiredApprovals !== undefined) {
        parameters.MinRequiredApprovals = [String(this.props.minRequiredApprovals)];
      }
    }
    const role = this.targetRole;
    return { bind: () => ({ arn, role, input: RuleTargetInput.fromObject(parameters) }) };
  }

  private addNotificationTarget(topic: ITopic): MdaaRole {
    const approvers = this.props.approvers ?? [];
    const approval =
      approvers.length > 0
        ? `It waits for ${this.props.minRequiredApprovals ?? 1} approval(s) from: ${approvers.join(', ')}. ` +
          'While the run started by an earlier match is still waiting, this run changes nothing, so one approval covers them all.'
        : 'It attaches the containment policy without approval.';
    // EventField.fromPath renders as an input-transformer variable, so these become InputPathsMap entries.
    const message = RuleTargetInput.fromMultilineText(
      [
        `AgentCore auto-containment: runtime ${this.props.runtimeName} was denied a listed call, so its contain runbook was started.`,
        `${approval} On a runtime that is already contained, the run changes nothing.`,
        `Account: ${EventField.account}`,
        `Region: ${EventField.region}`,
        `Time: ${EventField.time}`,
        `Event source: ${EventField.fromPath('$.detail.eventSource')}`,
        `Event: ${EventField.fromPath('$.detail.eventName')}`,
        `Error code: ${EventField.fromPath('$.detail.errorCode')}`,
        `Principal: ${EventField.fromPath('$.detail.userIdentity.arn')}`,
        `Source IP: ${EventField.fromPath('$.detail.sourceIPAddress')}`,
      ].join('\n'),
    );
    return addSnsNotificationTarget(this.rule, {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      topic,
      message,
      roleName: `agentcore-autocontain-notify-${this.props.runtimeName}`,
    });
  }

  /**
   * Alarms when EventBridge fails to deliver a match, for example because a permissions boundary or SCP refuses
   * `StartAutomationExecution`. Without it, a failed `contain` start would be silent.
   */
  private createFailedInvocationsAlarm(topic: ITopic): MdaaAlarm {
    return new MdaaAlarm(this, 'FailedInvocationsAlarm', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      alarmName: `agentcore-autocontain-failed-${this.props.runtimeName}`,
      alarmDescription: `The auto-contain rule of Bedrock AgentCore Runtime ${this.props.runtimeName} failed to deliver a match, such as a contain start that was refused`,
      metricName: 'FailedInvocations',
      namespace: 'AWS/Events',
      statistic: 'Sum',
      period: 300,
      dimensions: { RuleName: this.rule.ruleName },
      threshold: 0,
      evaluationPeriods: 1,
      comparisonOperator: 'GreaterThanThreshold',
      // The rule emits no FailedInvocations datapoints while nothing fails.
      treatMissingData: 'notBreaching',
      alarmActions: [topic.topicArn],
    });
  }
}
