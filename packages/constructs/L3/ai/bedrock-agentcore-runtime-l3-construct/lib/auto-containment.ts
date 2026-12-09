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
import { createHash } from 'node:crypto';
import { AutoContainAlarmProperty, AutoContainProperty, RuntimeContainment } from './containment';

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

const GUARDDUTY_EVENT_SOURCE = 'aws.guardduty';
const GUARDDUTY_FINDING_DETAIL_TYPE = 'GuardDuty Finding';
const CLOUDWATCH_EVENT_SOURCE = 'aws.cloudwatch';
const ALARM_STATE_CHANGE_DETAIL_TYPE = 'CloudWatch Alarm State Change';
const ALARM_STATE = 'ALARM';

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

/** GuardDuty severity at and above which a finding starts `contain` when `guardDuty.minSeverity` is omitted: High. */
export const DEFAULT_AUTO_CONTAIN_GUARDDUTY_MIN_SEVERITY = 7;

/** GuardDuty's severity range. */
const GUARDDUTY_MIN_SEVERITY = 1;
const GUARDDUTY_MAX_SEVERITY = 10;

/**
 * The most `alarms` entries one runtime takes. Every rule's ARN is listed in the shared target role's trust
 * policy, about 125 characters each at the longest partition, Region and rule name, so the denied-calls and
 * GuardDuty rules plus this many alarm rules stay near 1,750 characters, under IAM's default 2,048-character
 * limit for a role trust policy.
 */
export const MAX_AUTO_CONTAIN_ALARMS = 10;

const AUTO_CONTAIN_CONFIG_PATH = 'containment.autoContain';
const ALARMS_CONFIG_PATH = `${AUTO_CONTAIN_CONFIG_PATH}.alarms`;
const ACCOUNT_ID_PATTERN = /^\d{12}$/;

/** Options for {@link validateAutoContainSignals}. */
export interface AutoContainSignalValidationOptions {
  /** Whether the execution role is referenced through `roleArn`, so its unique ID is not known at synth. */
  readonly referencedExecutionRole: boolean;
}

/**
 * Rejects an `autoContain` block whose signals cannot work as written: one that turns off the denied-calls
 * signal and enables no other, so it would start `contain` on nothing; `eventSources` with the denied-calls
 * signal off, which nothing would read; and `guardDuty` on a `roleArn` execution role, whose unique ID the
 * finding match needs and synth cannot know.
 *
 * @throws Error naming the setting
 */
export function validateAutoContainSignals(
  autoContain: AutoContainProperty,
  options: AutoContainSignalValidationOptions,
): void {
  if (autoContain.deniedCalls === false) {
    if (!autoContain.guardDuty && !autoContain.alarms) {
      throw new Error(
        `${AUTO_CONTAIN_CONFIG_PATH}.deniedCalls is false and neither ${AUTO_CONTAIN_CONFIG_PATH}.guardDuty nor ` +
          `${ALARMS_CONFIG_PATH} is set, so the block would start contain on nothing. Set guardDuty or alarms, ` +
          'or remove deniedCalls: false.',
      );
    }
    if (autoContain.eventSources !== undefined) {
      throw new Error(
        `${EVENT_SOURCES_CONFIG_PATH} applies only to the denied-calls signal, which ` +
          `${AUTO_CONTAIN_CONFIG_PATH}.deniedCalls: false turns off. Remove eventSources, or remove deniedCalls: false.`,
      );
    }
  }
  if (autoContain.guardDuty && options.referencedExecutionRole) {
    throw new Error(
      `${AUTO_CONTAIN_CONFIG_PATH}.guardDuty matches findings by the execution role's unique ID, which is not ` +
        'known at synth for a roleArn role. Remove guardDuty and deploy the GuardDuty rule yourself, as in the ' +
        'module README\'s "Example EventBridge trigger".',
    );
  }
}

/**
 * Returns the lowest GuardDuty severity that starts `contain`: the configured value, or
 * {@link DEFAULT_AUTO_CONTAIN_GUARDDUTY_MIN_SEVERITY} when none is configured.
 *
 * @throws Error when the value is not a number from 1 to 10, GuardDuty's severity range
 */
export function resolveAutoContainGuardDutyMinSeverity(minSeverity?: number): number {
  if (minSeverity === undefined) {
    return DEFAULT_AUTO_CONTAIN_GUARDDUTY_MIN_SEVERITY;
  }
  if (
    typeof minSeverity !== 'number' ||
    !Number.isFinite(minSeverity) ||
    minSeverity < GUARDDUTY_MIN_SEVERITY ||
    minSeverity > GUARDDUTY_MAX_SEVERITY
  ) {
    throw new Error(
      `${AUTO_CONTAIN_CONFIG_PATH}.guardDuty.minSeverity must be a number from ${GUARDDUTY_MIN_SEVERITY} to ` +
        `${GUARDDUTY_MAX_SEVERITY}, GuardDuty's severity range; received ${JSON.stringify(minSeverity)}.`,
    );
  }
  return minSeverity;
}

/**
 * Rejects `alarms` entries a rule could never match, or that would create the same rule twice: an empty list,
 * an account that is not a 12-digit ID, a blank alarm name, or an account and alarm name listed more than once.
 *
 * @throws Error naming the entry and the setting
 */
export function validateAutoContainAlarms(alarms?: AutoContainAlarmProperty[]): void {
  if (alarms === undefined) {
    return;
  }
  if (alarms.length === 0) {
    throw new Error(`${ALARMS_CONFIG_PATH} must list at least one alarm. Omit it to contain on no alarm.`);
  }
  if (alarms.length > MAX_AUTO_CONTAIN_ALARMS) {
    throw new Error(
      `${ALARMS_CONFIG_PATH} lists ${alarms.length} alarms; at most ${MAX_AUTO_CONTAIN_ALARMS} are allowed, because ` +
        "the shared target role's trust policy names every rule and would exceed IAM's size limit. Trigger on a " +
        'composite alarm over the others instead.',
    );
  }
  alarms.forEach((alarm, index) => {
    if (typeof alarm.account !== 'string' || !ACCOUNT_ID_PATTERN.test(alarm.account)) {
      throw new Error(
        `${ALARMS_CONFIG_PATH}[${index}].account must be a 12-digit AWS account ID, quoted so YAML keeps it a ` +
          `string; received ${JSON.stringify(alarm.account)}.`,
      );
    }
    if (typeof alarm.alarmName !== 'string' || alarm.alarmName.trim() === '') {
      throw new Error(
        `${ALARMS_CONFIG_PATH}[${index}].alarmName must name the alarm; received ${JSON.stringify(alarm.alarmName)}.`,
      );
    }
  });
  const keys = alarms.map(alarmKey);
  const repeated = alarms.find((alarm, index) => keys.indexOf(alarmKey(alarm)) !== index);
  if (repeated) {
    throw new Error(
      `${ALARMS_CONFIG_PATH} lists alarm ${repeated.alarmName} in account ${repeated.account} more than once. ` +
        'List each alarm once.',
    );
  }
}

/** Identifies an `alarms` entry by its account and exact name; the account's fixed length keeps it unambiguous. */
function alarmKey(alarm: AutoContainAlarmProperty): string {
  return `${alarm.account}:${alarm.alarmName}`;
}

/**
 * A short, stable suffix for an `alarms` entry's resource names and construct IDs. Hashing keeps characters an
 * alarm name may hold out of rule names and SSM parameter paths, and keeps an entry's resources when the list
 * is reordered.
 */
function alarmNameSuffix(alarm: AutoContainAlarmProperty): string {
  return createHash('sha256').update(alarmKey(alarm)).digest('hex').slice(0, 8);
}

/** Inputs for the denied-calls rule of {@link RuntimeAutoContainment}. */
export interface AutoContainDeniedCallsSignal {
  /** ARN of the execution role whose denied calls start `contain`, matched against `sessionIssuer.arn`. */
  readonly executionRoleArn: string;
  /** Event sources to match, from {@link resolveAutoContainEventSources}. */
  readonly eventSources: string[];
}

/** Inputs for the GuardDuty rule of {@link RuntimeAutoContainment}. */
export interface AutoContainGuardDutySignal {
  /** Unique ID of the execution role, which prefixes the `principalId` of its sessions' access keys. */
  readonly executionRoleId: string;
  /** Lowest finding severity that starts `contain`, from {@link resolveAutoContainGuardDutyMinSeverity}. */
  readonly minSeverity: number;
}

/** Inputs for {@link RuntimeAutoContainment}, resolved and validated by the runtime L3 construct. */
export interface RuntimeAutoContainmentProps extends MdaaConstructProps {
  /** Runtime name from config; keys the resource names. */
  readonly runtimeName: string;
  /** The denied-calls signal; no denied-calls rule without it. */
  readonly deniedCalls?: AutoContainDeniedCallsSignal;
  /** The GuardDuty signal; no GuardDuty rule without it. */
  readonly guardDuty?: AutoContainGuardDutySignal;
  /** Alarms whose change to ALARM starts `contain`, one rule each, validated by {@link validateAutoContainAlarms}. */
  readonly alarms?: AutoContainAlarmProperty[];
  /** Passed to `contain` as its `Approvers` input. */
  readonly approvers?: string[];
  /** Passed to `contain` as its `MinRequiredApprovals` input. */
  readonly minRequiredApprovals?: number;
  /** The runtime's containment runbooks; the rules start its `contain` runbook with its responder policy. */
  readonly containment: RuntimeContainment;
  /**
   * The alarms topic, notified on each match so the containment, or the approval it waits for, reaches a
   * human, and by an alarm when a rule fails to start `contain`.
   */
  readonly notificationTopic?: ITopic;
}

/** One signal's rule, with the names and notification text of the resources that hang off it. */
interface SignalRule {
  readonly rule: MdaaRule;
  /** Name of the delivery role publishing the rule's matches to the alarms topic. */
  readonly notificationRoleName: string;
  /** First line of the notification. */
  readonly summary: string;
  /** Lines naming the event's fields, after the account, Region and time. */
  readonly detailLines: string[];
  readonly failedInvocationsAlarmId: string;
  readonly failedInvocationsAlarmName: string;
  /** Names the rule in the failed-invocations alarm's description. */
  readonly ruleLabel: string;
}

/**
 * Starts a runtime's `contain` runbook on signals about it, one EventBridge rule per signal: CloudTrail
 * recording its execution role being denied a call to a listed service (a prompt-injected agent probing its
 * permissions makes such calls; a working agent does not), GuardDuty findings about the execution role, and
 * named CloudWatch alarms entering ALARM. Every rule passes `SkipIfContained` and the same approvals, so
 * matches after containment change nothing and do not push the release gate out, and with approvers, matches
 * while an earlier match's run waits for approval change nothing either, whichever rule they come from.
 */
export class RuntimeAutoContainment extends Construct {
  /** The denied-calls rule; undefined with `deniedCalls: false`. */
  public readonly rule?: MdaaRule;
  /** The GuardDuty findings rule; undefined without `guardDuty`. */
  public readonly guardDutyRule?: MdaaRule;
  /** One rule per `alarms` entry, in config order. */
  public readonly alarmRules: MdaaRule[];
  /** The role every rule assumes to start `contain`. */
  public readonly targetRole: MdaaRole;
  /** The roles publishing each rule's matches to the alarms topic; empty without a topic. */
  public readonly notificationRoles: MdaaRole[];
  /** Alarms on each rule's failed invocations, such as a `contain` start refused; empty without a topic. */
  public readonly failedInvocationsAlarms: MdaaAlarm[];
  private readonly props: RuntimeAutoContainmentProps;

  constructor(scope: Construct, id: string, props: RuntimeAutoContainmentProps) {
    super(scope, id);
    this.props = props;

    const deniedCalls = props.deniedCalls ? this.createDeniedCallsRule(props.deniedCalls) : undefined;
    const guardDuty = props.guardDuty ? this.createGuardDutyRule(props.guardDuty) : undefined;
    const alarms = (props.alarms ?? []).map(alarm => this.createAlarmRule(alarm));
    const signals = [...(deniedCalls ? [deniedCalls] : []), ...(guardDuty ? [guardDuty] : []), ...alarms];
    if (signals.length === 0) {
      throw new Error('Internal error: RuntimeAutoContainment needs at least one signal.');
    }
    this.rule = deniedCalls?.rule;
    this.guardDutyRule = guardDuty?.rule;
    this.alarmRules = alarms.map(signal => signal.rule);

    this.targetRole = this.createTargetRole(signals.map(signal => signal.rule));
    const topic = props.notificationTopic;
    signals.forEach(signal => signal.rule.addTarget(this.containTarget()));
    this.notificationRoles = topic ? signals.map(signal => this.addNotificationTarget(signal, topic)) : [];
    this.failedInvocationsAlarms = topic ? signals.map(signal => this.createFailedInvocationsAlarm(signal, topic)) : [];
  }

  /** The rule on CloudTrail events in which the execution role was denied a call to a listed service. */
  private createDeniedCallsRule(signal: AutoContainDeniedCallsSignal): SignalRule {
    const runtimeName = this.props.runtimeName;
    const rule = new MdaaRule(this, 'Rule', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      ruleName: `autocontain-${runtimeName}`,
      description: `Starts the contain runbook of Bedrock AgentCore Runtime ${runtimeName} when its execution role is denied a call to a listed service`,
      enabled: true,
      eventPattern: {
        source: Match.prefix(AWS_EVENT_SOURCE_PREFIX),
        detailType: [CLOUDTRAIL_API_CALL_DETAIL_TYPE],
        detail: {
          eventSource: signal.eventSources,
          errorCode: AUTO_CONTAIN_ERROR_CODES,
          userIdentity: { sessionContext: { sessionIssuer: { arn: [signal.executionRoleArn] } } },
        },
      },
    });
    const cfnRule = rule.node.defaultChild;
    if (!(cfnRule instanceof CfnRule)) {
      throw new TypeError('Internal error: MdaaRule has no CfnRule, so the auto-contain rule state cannot be set.');
    }
    // MdaaRule exposes only enabled/disabled; the default ENABLED state skips read-only management events.
    cfnRule.state = ALL_MANAGEMENT_EVENTS_STATE;
    return {
      rule,
      notificationRoleName: `agentcore-autocontain-notify-${runtimeName}`,
      summary: `AgentCore auto-containment: runtime ${runtimeName} was denied a listed call, so its contain runbook was started.`,
      detailLines: [
        `Event source: ${EventField.fromPath('$.detail.eventSource')}`,
        `Event: ${EventField.fromPath('$.detail.eventName')}`,
        `Error code: ${EventField.fromPath('$.detail.errorCode')}`,
        `Principal: ${EventField.fromPath('$.detail.userIdentity.arn')}`,
        `Source IP: ${EventField.fromPath('$.detail.sourceIPAddress')}`,
      ],
      failedInvocationsAlarmId: 'FailedInvocationsAlarm',
      failedInvocationsAlarmName: `agentcore-autocontain-failed-${runtimeName}`,
      ruleLabel: 'auto-contain rule',
    };
  }

  /**
   * The rule on GuardDuty findings at or above the severity whose access key belongs to a session of the
   * execution role. An assumed-role session's `principalId` is `<role unique ID>:<session name>`, so the
   * prefix with the trailing colon matches this role's sessions only.
   */
  private createGuardDutyRule(signal: AutoContainGuardDutySignal): SignalRule {
    const runtimeName = this.props.runtimeName;
    const rule = new MdaaRule(this, 'GuardDutyRule', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      ruleName: `autocontain-guardduty-${runtimeName}`,
      description: `Starts the contain runbook of Bedrock AgentCore Runtime ${runtimeName} on GuardDuty findings of severity ${signal.minSeverity} or higher about its execution role`,
      enabled: true,
      eventPattern: {
        source: [GUARDDUTY_EVENT_SOURCE],
        detailType: [GUARDDUTY_FINDING_DETAIL_TYPE],
        detail: {
          severity: Match.greaterThanOrEqual(signal.minSeverity),
          resource: { accessKeyDetails: { principalId: Match.prefix(`${signal.executionRoleId}:`) } },
        },
      },
    });
    return {
      rule,
      notificationRoleName: `agentcore-autocontain-guardduty-notify-${runtimeName}`,
      summary: `AgentCore auto-containment: GuardDuty reported a finding about the execution role of runtime ${runtimeName}, so its contain runbook was started.`,
      detailLines: [
        `Finding type: ${EventField.fromPath('$.detail.type')}`,
        `Severity: ${EventField.fromPath('$.detail.severity')}`,
        `Finding ID: ${EventField.fromPath('$.detail.id')}`,
        `Title: ${EventField.fromPath('$.detail.title')}`,
      ],
      failedInvocationsAlarmId: 'GuardDutyFailedInvocationsAlarm',
      failedInvocationsAlarmName: `agentcore-autocontain-guardduty-failed-${runtimeName}`,
      ruleLabel: 'GuardDuty auto-contain rule',
    };
  }

  /**
   * The rule on one alarm, matched by the account it is raised in and its exact name, entering ALARM. A
   * forwarded event keeps its source account in `account`, so another account's alarm of the same name does
   * not match. `region` is left open, since an account may forward alarms from several Regions.
   */
  private createAlarmRule(alarm: AutoContainAlarmProperty): SignalRule {
    const runtimeName = this.props.runtimeName;
    // Construct IDs and names come from the entry's content rather than its list index, so reordering or
    // removing another entry replaces no resource of this one.
    const suffix = alarmNameSuffix(alarm);
    const rule = new MdaaRule(this, `Alarm${suffix}Rule`, {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      ruleName: `autocontain-alarm-${suffix}-${runtimeName}`,
      description: `Starts the contain runbook of Bedrock AgentCore Runtime ${runtimeName} when alarm ${alarm.alarmName} in account ${alarm.account} enters ALARM`,
      enabled: true,
      eventPattern: {
        source: [CLOUDWATCH_EVENT_SOURCE],
        detailType: [ALARM_STATE_CHANGE_DETAIL_TYPE],
        account: [alarm.account],
        detail: { alarmName: [alarm.alarmName], state: { value: [ALARM_STATE] } },
      },
    });
    return {
      rule,
      notificationRoleName: `agentcore-autocontain-alarm-${suffix}-notify-${runtimeName}`,
      summary: `AgentCore auto-containment: an alarm entered ALARM, so the contain runbook of runtime ${runtimeName} was started.`,
      detailLines: [
        `Alarm: ${EventField.fromPath('$.detail.alarmName')}`,
        `Reason: ${EventField.fromPath('$.detail.state.reason')}`,
      ],
      failedInvocationsAlarmId: `Alarm${suffix}FailedInvocationsAlarm`,
      failedInvocationsAlarmName: `agentcore-autocontain-alarm-${suffix}-failed-${runtimeName}`,
      ruleLabel: `auto-contain rule for alarm ${alarm.alarmName} in account ${alarm.account}`,
    };
  }

  /**
   * The role EventBridge assumes to start `contain`, holding the contain responder policy. Trusted only for
   * these rules, by ARNs built from the rules' names, since each rule references this role as its target.
   */
  private createTargetRole(rules: MdaaRule[]): MdaaRole {
    const sourceArns = rules.map(rule => rule.ruleArnForTrustPolicy);
    return new MdaaRole(this, 'TargetRole', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      roleName: `agentcore-autocontain-${this.props.runtimeName}`,
      assumedBy: new ServicePrincipal('events.amazonaws.com', {
        conditions: {
          StringEquals: {
            'aws:SourceAccount': Stack.of(this).account,
            'aws:SourceArn': sourceArns.length === 1 ? sourceArns[0] : sourceArns,
          },
        },
      }),
      description: `Lets the auto-contain ${rules.length === 1 ? 'rule' : 'rules'} of Bedrock AgentCore Runtime ${this.props.runtimeName} start its contain runbook`,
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

  private addNotificationTarget(signal: SignalRule, topic: ITopic): MdaaRole {
    const approvers = this.props.approvers ?? [];
    const approval =
      approvers.length > 0
        ? `It waits for ${this.props.minRequiredApprovals ?? 1} approval(s) from: ${approvers.join(', ')}. ` +
          'While the run started by an earlier match is still waiting, this run changes nothing, so one approval covers them all.'
        : 'It attaches the containment policy without approval.';
    // EventField.fromPath renders as an input-transformer variable, so these become InputPathsMap entries.
    const message = RuleTargetInput.fromMultilineText(
      [
        signal.summary,
        `${approval} On a runtime that is already contained, the run changes nothing.`,
        `Account: ${EventField.account}`,
        `Region: ${EventField.region}`,
        `Time: ${EventField.time}`,
        ...signal.detailLines,
      ].join('\n'),
    );
    return addSnsNotificationTarget(signal.rule, {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      topic,
      message,
      roleName: signal.notificationRoleName,
    });
  }

  /**
   * Alarms when EventBridge fails to deliver a rule's match, for example because a permissions boundary or SCP
   * refuses `StartAutomationExecution`. Without it, a failed `contain` start would be silent.
   */
  private createFailedInvocationsAlarm(signal: SignalRule, topic: ITopic): MdaaAlarm {
    return new MdaaAlarm(this, signal.failedInvocationsAlarmId, {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      alarmName: signal.failedInvocationsAlarmName,
      alarmDescription: `The ${signal.ruleLabel} of Bedrock AgentCore Runtime ${this.props.runtimeName} failed to deliver a match, such as a contain start that was refused`,
      metricName: 'FailedInvocations',
      namespace: 'AWS/Events',
      statistic: 'Sum',
      period: 300,
      dimensions: { RuleName: signal.rule.ruleName },
      threshold: 0,
      evaluationPeriods: 1,
      comparisonOperator: 'GreaterThanThreshold',
      // The rule emits no FailedInvocations datapoints while nothing fails.
      treatMissingData: 'notBreaching',
      alarmActions: [topic.topicArn],
    });
  }
}
