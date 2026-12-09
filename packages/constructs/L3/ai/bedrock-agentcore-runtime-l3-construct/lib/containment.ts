/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaNagSuppressions, MdaaParamAndOutput } from '@aws-mdaa/construct';
import { MdaaManagedPolicy, MdaaRole } from '@aws-mdaa/iam-constructs';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { aws_ssm as ssm, Stack } from 'aws-cdk-lib';
import { Effect, PolicyDocument, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Containment runbooks for the runtime's execution role. Enabled by default: the module creates a
 * deny-all containment policy (unattached), `contain` and `release` Systems Manager Automation runbooks
 * that attach and detach it, an automation role for each runbook, and two responder policies that grant
 * permission to start each runbook, for customers to attach to their own roles (the auto-contain rule's
 * target role, when `autoContain` is set, holds the contain one). Nothing changes for the agent until `contain` is run.
 *
 * Use cases: incident response on a compromised agent, automated containment from GuardDuty or DNS
 * Firewall findings, opting out where incident response runs centrally
 *
 * AWS: IAM managed policies + role, Systems Manager Automation documents
 *
 * Validation: Optional; omit for the default (enabled)
 */
export interface ContainmentProperty {
  /**
   * Whether to create the containment policy, runbooks, automation roles, responder policies and their
   * SSM parameters. Set `false` for a `roleArn` role whose owner contains it with their own tooling, or
   * where incident response runs centrally and roles with IAM write permissions are not allowed outside it.
   *
   * Use cases: central incident-response tooling, externally managed execution roles
   *
   * AWS: gates creation of the containment IAM resources and Automation documents
   *
   * Validation: Optional; Boolean
   * @default true
   **/
  readonly enabled?: boolean;
  /**
   * Starts `contain` automatically on a signal about this runtime. Opt-in: the presence of the block enables
   * it, and by default its only signal is the execution role being denied a call to a listed service
   * (`deniedCalls`). `guardDuty` and `alarms` add GuardDuty findings on the execution role and named
   * CloudWatch alarms, including ones forwarded from another account. A match is an outage: the agent stays
   * contained until someone runs `release`, which refuses until the release gate opens (at least about 9 hours
   * with defaults) unless forced, so enable only signals a working agent never trips.
   *
   * Use cases: automatic containment without cross-account detection wiring, a second signal that names
   * the runtime directly, containing on GuardDuty findings or on an alarm in a central account, such as a DNS Firewall block
   *
   * AWS: EventBridge rules on CloudTrail events, GuardDuty findings and CloudWatch alarm state changes ->
   * Systems Manager Automation (`contain`), plus the alarms SNS topic when there is one
   *
   * Validation: Optional; AutoContainProperty; requires containment enabled; `deniedCalls` requires a
   * CloudTrail trail logging read and write management events
   **/
  readonly autoContain?: AutoContainProperty;
}

/**
 * Automatic containment on signals about this runtime. MDAA creates one EventBridge rule per signal, each
 * starting the `contain` runbook with `SkipIfContained` and the shared `approvers` and `minRequiredApprovals`,
 * and notifying the alarms topic:
 * - `deniedCalls` (on by default): CloudTrail events in which this runtime's execution role was denied a call
 *   to a listed service. Denied read-only calls match too, since most reconnaissance is `Describe*`, `List*`
 *   and `Get*`.
 * - `guardDuty`: GuardDuty findings at or above a severity whose access key belongs to the execution role.
 * - `alarms`: one rule per named CloudWatch alarm entering the ALARM state in a named account.
 *
 * Use cases: containing a prompt-injected agent that probes its permissions, containing on GuardDuty findings
 * about the agent's credentials, containing on an alarm forwarded to the runtime's account from a central account
 *
 * AWS: EventBridge rules (the denied-calls rule in state `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`),
 * target role, SSM Automation
 *
 * Validation: Optional; at least one signal; omit eventSources for the default list
 */
export interface AutoContainProperty {
  /**
   * Whether the execution role's denied calls to `eventSources` start `contain`. Set `false` to contain only
   * on `guardDuty` or `alarms`, which drops the denied-calls rule and its CloudTrail-trail prerequisite.
   *
   * Use cases: containing only on GuardDuty findings or forwarded alarms, accounts without a CloudTrail trail
   * logging management events
   *
   * AWS: EventBridge rule on CloudTrail `AWS API Call via CloudTrail` events
   *
   * Validation: Optional; Boolean; `false` requires `guardDuty` or `alarms` and fails synth with
   * `eventSources`
   * @default true
   **/
  readonly deniedCalls?: boolean;
  /**
   * CloudTrail event sources whose denied calls by the execution role start `contain`, for the `deniedCalls`
   * signal only. Replaces the default list rather than extending it. IAM, Organizations and CloudFront
   * events are logged only in us-east-1, so listing them fails synth when the stack's Region is known and is
   * another one, and warns when the Region is unresolved at synth. A source whose service the execution role
   * is granted, by the module or by `policies`, fails synth, because a call just outside the grant would
   * contain a healthy agent.
   *
   * Use cases: adding services the agent has no business calling, removing one the agent uses
   *
   * AWS: EventBridge `detail.eventSource` pattern match
   *
   * Validation: Optional; String[]; non-empty; each `<service>.amazonaws.com`; fails synth with
   * `deniedCalls: false`
   * @default ["ec2.amazonaws.com", "cloudtrail.amazonaws.com", "guardduty.amazonaws.com"]
   * @minItems 1
   **/
  readonly eventSources?: string[];
  /**
   * Principals passed to `contain` as its `Approvers` input by every signal's rule, any one of whom must
   * approve before the containment policy is attached: IAM role ARNs, assumed-role ARNs, IAM user ARNs or
   * IAM user names, as `aws:approve` accepts them. Approval requests send no notification of their own, so
   * pair this with a topic from the runtime's top-level `alarms` block. Omit to contain immediately.
   *
   * Use cases: requiring a human before the outage
   *
   * AWS: `aws:approve` step in the `contain` Automation runbook
   *
   * Validation: Optional; String[]; 1 to 10 entries, the `aws:approve` maximum
   * @minItems 1
   * @maxItems 10
   **/
  readonly approvers?: string[];
  /**
   * How many of `approvers`, each a different principal, must approve before the containment policy is
   * attached. Passed to `contain` as its `MinRequiredApprovals` input.
   *
   * Use cases: requiring two people to approve an automatic outage
   *
   * AWS: `MinRequiredApprovals` of the `aws:approve` step in the `contain` Automation runbook
   *
   * Validation: Optional; Integer; 1 to the number of approvers
   * @default 1
   * @TJS-type integer
   * @minimum 1
   * @maximum 10
   **/
  readonly minRequiredApprovals?: number;
  /**
   * Starts `contain` on GuardDuty findings about the execution role: a finding at or above `minSeverity`
   * whose `resource.accessKeyDetails.principalId` starts with the role's unique ID, as an assumed-role session
   * of the role does. Findings about other principals in the account never match. Supported only for the
   * execution role the module creates, since a `roleArn` role's ID is not known at synth.
   *
   * Use cases: containing an agent whose credentials are used from a malicious IP, or behave anomalously
   *
   * AWS: EventBridge rule on `aws.guardduty` `GuardDuty Finding` events on the account's default bus;
   * requires GuardDuty enabled in the runtime's account and Region
   *
   * Validation: Optional; AutoContainGuardDutyProperty; fails synth with `roleArn`
   **/
  readonly guardDuty?: AutoContainGuardDutyProperty;
  /**
   * CloudWatch alarms whose change to the ALARM state starts `contain`, each matched by the account it is
   * raised in and its exact name. An alarm in another account reaches this rule only when that account
   * forwards it to this account's default event bus and the bus's resource policy allows `events:PutEvents`
   * from it, which the module does not create. The Region is not matched, so an alarm of that name raised
   * in the named account in any Region, and forwarded here, matches. Anyone in the named account who can set
   * the alarm's state can contain the runtime.
   *
   * Use cases: containing on a DNS Firewall block alarm raised in a central networking account, containing on an alarm
   * in the runtime's own account
   *
   * AWS: one EventBridge rule per entry on `aws.cloudwatch` `CloudWatch Alarm State Change` events
   *
   * Validation: Optional; AutoContainAlarmProperty[]; 1 to 10 entries, so the shared target role's trust
   * policy, which names every rule, stays within IAM's size limit; no two entries with the same account and
   * alarm name
   * @minItems 1
   * @maxItems 10
   * @uniqueItems true
   **/
  readonly alarms?: AutoContainAlarmProperty[];
}

/**
 * GuardDuty findings that start `contain`: those about the runtime's execution role at or above a severity.
 *
 * Use cases: containing on High-severity findings only, or on Medium ones as well
 *
 * AWS: EventBridge `detail.severity` numeric match on GuardDuty findings
 *
 * Validation: Optional; omit minSeverity for 7 (High)
 */
export interface AutoContainGuardDutyProperty {
  /**
   * Lowest GuardDuty severity that starts `contain`. GuardDuty rates findings from 1 to 10: Low below 4,
   * Medium from 4, High from 7 and Critical from 9. Set 4 to include Medium findings such as
   * `UnauthorizedAccess:IAMUser/MaliciousIPCaller`; Low findings never contain by default.
   *
   * Use cases: containing on High and Critical findings only, including Medium ones
   *
   * AWS: EventBridge `detail.severity` `>=` numeric match
   *
   * Validation: Optional; Number; 1 to 10, decimals allowed
   * @default 7
   * @minimum 1
   * @maximum 10
   **/
  readonly minSeverity?: number;
}

/**
 * A CloudWatch alarm whose change to the ALARM state starts `contain`.
 *
 * Use cases: a DNS Firewall block alarm forwarded from a central networking account
 *
 * AWS: EventBridge `account` and `detail.alarmName` exact match, with `detail.state.value` ALARM
 *
 * Validation: Required account and alarmName
 */
export interface AutoContainAlarmProperty {
  /**
   * The 12-digit ID of the account the alarm is raised in: the runtime's own account, or the account that
   * forwards the alarm's state changes to the runtime account's default event bus.
   *
   * Use cases: a central networking or security account, the runtime's own account
   *
   * AWS: EventBridge `account` exact match
   *
   * Validation: Required; String; 12 digits
   * @pattern ^\d{12}$
   **/
  readonly account: string;
  /**
   * The exact name of the alarm. A VPC-scoped alarm, such as one on DNS Firewall blocks, contains every
   * runtime that names it. Matched in every Region the account forwards it from.
   *
   * Use cases: a DNS Firewall block alarm, an alarm on the agent's own metrics
   *
   * AWS: EventBridge `detail.alarmName` exact match
   *
   * Validation: Required; String; non-empty
   * @minLength 1
   **/
  readonly alarmName: string;
}

/** Tag the `contain` runbook writes on the execution role; the `release` runbook's gate is measured from it. */
export const CONTAINMENT_TAG_KEY = 'mdaa:agentcore:contained-at';

/** AgentCore's `lifecycleConfiguration.maxLifetime` when the runtime does not set one. */
export const AGENTCORE_DEFAULT_MAX_LIFETIME_SECONDS = 28800;

/** CDK context key for accounts whose managed-policies-per-role quota was raised through Service Quotas. */
export const MANAGED_POLICIES_PER_ROLE_QUOTA_CONTEXT_KEY = '@aws-mdaa/managedPoliciesPerRoleQuota';

/** IAM's default managed-policies-per-role quota. */
export const DEFAULT_MANAGED_POLICIES_PER_ROLE_QUOTA = 20;

/** Log writes the containment policy leaves allowed on the runtime's own log groups. */
const LOG_WRITE_ACTIONS = ['logs:CreateLogStream', 'logs:PutLogEvents'];

const AUTOMATION_SCRIPT_RUNTIME = 'python3.12';
const EXECUTE_SCRIPT_ACTION = 'aws:executeScript';
const EXECUTE_AWS_API_ACTION = 'aws:executeAwsApi';

// Both runbooks resolve the role name from its ARN first; later steps read it from this output.
const RESOLVE_ROLE_STEP = 'ResolveExecutionRole';
const EXECUTION_ROLE_NAME = `{{ ${RESOLVE_ROLE_STEP}.RoleName }}`;

const ATTACH_STEP = 'AttachContainmentPolicy';
const DETACH_STEP = 'DetachContainmentPolicy';
const STOP_SESSIONS_STEP = 'StopSessions';
const SKIP_IF_CONTAINED_SCRIPT = 'check_contained.py';
const BOOLEAN_TYPE = 'Boolean';
const CHECK_APPROVERS_STEP = 'CheckApprovers';

// AWS reserves these as SSM document name prefixes; CreateDocument rejects them at deploy.
const RESERVED_DOCUMENT_NAME_PREFIXES = ['aws', 'amazon', 'amzn'];

const SSM_SERVICE_AUTHORIZATION_URL =
  'https://docs.aws.amazon.com/service-authorization/latest/reference/list_ssm.html';

/**
 * Resolves the managed-policies-per-role quota from the `@aws-mdaa/managedPoliciesPerRoleQuota` context
 * value, defaulting to IAM's default quota. The value only raises the limit, so anything that is not an
 * integer of at least the default is rejected.
 *
 * @throws Error when the context value is set but is not an integer of at least 20
 */
export function resolveManagedPoliciesPerRoleQuota(contextValue: unknown): number {
  if (contextValue === undefined || contextValue === null) {
    return DEFAULT_MANAGED_POLICIES_PER_ROLE_QUOTA;
  }
  // Context set in mdaa.yaml arrives as a string, possibly still wrapped in quotes.
  const raw =
    typeof contextValue === 'string'
      ? contextValue
          .trim()
          .replace(/(^")|("$)/g, '')
          .trim()
      : contextValue;
  let quota = Number.NaN;
  if (typeof raw === 'number') {
    quota = raw;
  } else if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    quota = Number(raw);
  }
  if (!Number.isInteger(quota) || quota < DEFAULT_MANAGED_POLICIES_PER_ROLE_QUOTA) {
    throw new Error(
      `${MANAGED_POLICIES_PER_ROLE_QUOTA_CONTEXT_KEY} must be an integer of at least ` +
        `${DEFAULT_MANAGED_POLICIES_PER_ROLE_QUOTA} (IAM's default managed-policies-per-role quota); ` +
        `received ${JSON.stringify(contextValue)}.`,
    );
  }
  return quota;
}

/** Inputs for {@link validateManagedPolicyHeadroom}. */
export interface ManagedPolicyHeadroomProps {
  /** Runtime name, for the error message. */
  readonly runtimeName: string;
  /** Managed policies the execution role carries before containment. */
  readonly attachedCount: number;
  /** Effective managed-policies-per-role quota. */
  readonly quota: number;
}

/**
 * Fails synth when attaching the containment policy would exceed the role's managed-policy quota. The
 * check runs at synth because `contain` would otherwise fail with `LimitExceeded` mid-incident.
 *
 * @throws Error naming the quota and the context key when there is no headroom
 */
export function validateManagedPolicyHeadroom(props: ManagedPolicyHeadroomProps): void {
  if (props.attachedCount + 1 <= props.quota) {
    return;
  }
  throw new Error(
    `Runtime "${props.runtimeName}": the execution role carries ${props.attachedCount} managed policies, and ` +
      `containment attaches one more, which exceeds the managed-policies-per-role quota of ${props.quota}. ` +
      `Remove a policies[].policyArn entry, set containment.enabled: false, or, once a Service Quotas ` +
      `increase is approved for the account, set the ${MANAGED_POLICIES_PER_ROLE_QUOTA_CONTEXT_KEY} context ` +
      `value to the new quota.`,
  );
}

/** Inputs for {@link RuntimeContainment}, resolved by the runtime L3 construct. */
export interface RuntimeContainmentProps extends MdaaConstructProps {
  /** Runtime name from config; keys the resource names and SSM parameters. */
  readonly runtimeName: string;
  /** ID of the runtime; its service-created log groups are named `<runtime ID>-<endpoint>`. */
  readonly runtimeId: string;
  /** ARN of the runtime. */
  readonly runtimeArn: string;
  /** ARNs of every endpoint a session can run under: DEFAULT, plus the named endpoint when configured. */
  readonly runtimeEndpointArns: string[];
  /** Endpoint names `contain` accepts as its `Qualifier` input; the first is the default. */
  readonly qualifiers: string[];
  /**
   * ARN of the execution role containment acts on. May be a deploy-time value such as an SSM dynamic
   * reference; the runbooks derive the role name from it when they run.
   */
  readonly executionRoleArn: string;
  /** The runtime's maximum session lifetime, fixed into the `release` gate. */
  readonly maxLifetimeSeconds: number;
}

type Verb = 'contain' | 'release';

type StepOutput = { Name: string; Selector: string; Type: string };

/** Fields common to every runbook step built by {@link RuntimeContainment}. */
interface StepOptions {
  readonly name: string;
  readonly onFailure?: string;
  readonly isCritical?: boolean;
  readonly isEnd?: boolean;
  readonly outputs?: StepOutput[];
}

interface ScriptStepOptions extends StepOptions {
  /** File under `src/automation/containment/` whose `handler` the step runs. */
  readonly file: string;
  readonly payload: { [key: string]: unknown };
}

interface IamStepOptions extends StepOptions {
  readonly api: string;
  readonly inputs: { [key: string]: unknown };
}

function payloadOutput(name: string, type: string): StepOutput {
  return { Name: name, Selector: `$.Payload.${name}`, Type: type };
}

function capitalize(verb: Verb): string {
  return verb === 'contain' ? 'Contain' : 'Release';
}

function formatHours(seconds: number): string {
  const hours = Math.round((seconds / 3600) * 10) / 10;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/**
 * Deploys the containment mechanism for one AgentCore runtime: an unattached deny-all policy for the
 * execution role, `contain` and `release` Automation runbooks, and a separate automation role for each
 * runbook. Both roles trust only Systems Manager Automation executions in this account. The contain role can only
 * attach the containment policy, write the containment tag, read the role's attached policies and stop
 * sessions; the release role can only detach it, remove the tag and read the role. Responder policies grant
 * starting each runbook with its own role, so holding the contain grant never confers the ability to release.
 *
 * Every AWS call made with the execution role is denied except log writes to the runtime's own log groups,
 * so the contained agent's activity is still recorded. Running sessions are cut off at their next AWS call,
 * and the Deny also applies to credentials copied out of a session.
 */
export class RuntimeContainment extends Construct {
  public readonly containmentPolicy: MdaaManagedPolicy;
  public readonly containAutomationRole: MdaaRole;
  public readonly releaseAutomationRole: MdaaRole;
  public readonly containRunbook: ssm.CfnDocument;
  public readonly releaseRunbook: ssm.CfnDocument;
  public readonly containResponderPolicy: MdaaManagedPolicy;
  public readonly releaseResponderPolicy: MdaaManagedPolicy;
  private readonly props: RuntimeContainmentProps;
  /** Name of the `contain` document, which its deduplication step looks up active runs of. */
  private readonly containRunbookName: string;

  constructor(scope: Construct, id: string, props: RuntimeContainmentProps) {
    super(scope, id);
    this.props = props;

    this.containmentPolicy = this.createContainmentPolicy();
    this.containAutomationRole = this.createAutomationRole('contain');
    this.releaseAutomationRole = this.createAutomationRole('release');

    const containRunbookName = this.runbookName('contain');
    this.containRunbookName = containRunbookName;
    const releaseRunbookName = this.runbookName('release');
    this.containRunbook = this.createRunbook('ContainRunbook', containRunbookName, this.containRunbookContent());
    this.releaseRunbook = this.createRunbook('ReleaseRunbook', releaseRunbookName, this.releaseRunbookContent());

    const containParam = this.publish('contain-runbook-name', this.containRunbook.ref);
    const releaseParam = this.publish('release-runbook-name', this.releaseRunbook.ref);
    this.publish('contain-automation-role-arn', this.containAutomationRole.roleArn);
    this.publish('release-automation-role-arn', this.releaseAutomationRole.roleArn);

    this.containResponderPolicy = this.createResponderPolicy('contain', containRunbookName, containParam);
    this.releaseResponderPolicy = this.createResponderPolicy('release', releaseRunbookName, releaseParam);
    this.publish('contain-responder-policy-arn', this.containResponderPolicy.managedPolicyArn);
    this.publish('release-responder-policy-arn', this.releaseResponderPolicy.managedPolicyArn);
  }

  private createContainmentPolicy(): MdaaManagedPolicy {
    const stack = Stack.of(this);
    // `*` in an IAM ARN matches across `:`, so this one pattern covers the log groups and their
    // `:log-stream:*` ARNs. The runtime ID is unique to this runtime, so no other runtime's log groups match.
    // The policy is never attached by CloudFormation, so referencing the runtime creates no dependency cycle.
    const ownLogGroups = `arn:${stack.partition}:logs:${stack.region}:${stack.account}:log-group:/aws/bedrock-agentcore/runtimes/${this.props.runtimeId}-*`;
    return new MdaaManagedPolicy(this, 'ContainmentPolicy', {
      naming: this.props.naming,
      managedPolicyName: `agentcore-containment-${this.props.runtimeName}`,
      description: `Containment for Bedrock AgentCore Runtime ${this.props.runtimeName}: attached by its contain runbook`,
      document: new PolicyDocument({
        statements: [
          new PolicyStatement({
            sid: 'DenyAllExceptLogWrites',
            effect: Effect.DENY,
            notActions: LOG_WRITE_ACTIONS,
            resources: ['*'],
          }),
          new PolicyStatement({
            sid: 'DenyLogWritesOutsideOwnLogGroups',
            effect: Effect.DENY,
            actions: LOG_WRITE_ACTIONS,
            notResources: [ownLogGroups],
          }),
        ],
      }),
    });
  }

  /**
   * One role per runbook: a principal who may pass the contain role to any Automation document can still
   * only attach, tag and stop sessions with it, never detach.
   */
  private createAutomationRole(verb: Verb): MdaaRole {
    const policy = new MdaaManagedPolicy(this, `${capitalize(verb)}AutomationPolicy`, {
      naming: this.props.naming,
      managedPolicyName: `agentcore-${verb}-automation-${this.props.runtimeName}`,
      description: `Permissions for the ${verb} runbook of Bedrock AgentCore Runtime ${this.props.runtimeName}`,
      document: new PolicyDocument({
        statements: verb === 'contain' ? this.containAutomationStatements() : this.releaseAutomationStatements(),
      }),
    });
    if (verb === 'contain') {
      MdaaNagSuppressions.addCodeResourceSuppressions(policy, [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'ssm:DescribeAutomationExecutions supports no resource-level permissions, so it is granted on *, and ' +
            'ssm:GetAutomationExecution requires the automation-execution resource, whose ID is generated when an ' +
            "execution starts, so it is granted on this account and Region's executions. Both are read-only: the " +
            "contain runbook's deduplication step uses them to find earlier active runs of its own document and " +
            `read the inputs they were started with. See ${SSM_SERVICE_AUTHORIZATION_URL}`,
          appliesTo: ['Resource::*', { regex: String.raw`/^Resource::arn:.+:ssm:.+:automation-execution\/\*$/` }],
        },
      ]);
    }
    return new MdaaRole(this, `${capitalize(verb)}AutomationRole`, {
      naming: this.props.naming,
      roleName: `agentcore-${verb}-${this.props.runtimeName}`,
      assumedBy: this.automationPrincipal(),
      description: `Runs the ${verb} runbook of Bedrock AgentCore Runtime ${this.props.runtimeName}`,
      managedPolicies: [policy],
    });
  }

  private ssmArnPrefix(): string {
    const stack = Stack.of(this);
    return `arn:${stack.partition}:ssm:${stack.region}:${stack.account}`;
  }

  /** Systems Manager, only for Automation executions in this account and region. */
  private automationPrincipal(): ServicePrincipal {
    const stack = Stack.of(this);
    return new ServicePrincipal('ssm.amazonaws.com', {
      conditions: {
        StringEquals: { 'aws:SourceAccount': stack.account },
        ArnLike: { 'aws:SourceArn': `${this.ssmArnPrefix()}:automation-execution/*` },
      },
    });
  }

  private containAutomationStatements(): PolicyStatement[] {
    return [
      this.containmentPolicyStatement('AttachContainmentPolicyOnly', 'iam:AttachRolePolicy'),
      this.containmentTagStatement('TagContainmentTimeOnly', 'iam:TagRole'),
      // StopRuntimeSession authorizes against both the runtime and the endpoint the session runs under.
      new PolicyStatement({
        sid: 'StopRuntimeSessions',
        effect: Effect.ALLOW,
        actions: ['bedrock-agentcore:StopRuntimeSession'],
        resources: [this.props.runtimeArn, ...this.props.runtimeEndpointArns],
      }),
      // SkipIfContained reads the attachments to tell whether the role is already contained.
      new PolicyStatement({
        sid: 'ReadAttachedPoliciesForSkip',
        effect: Effect.ALLOW,
        actions: ['iam:ListAttachedRolePolicies'],
        resources: [this.props.executionRoleArn],
      }),
      // SkipIfContained also lists this document's active runs, so matches before the first approval do not
      // each queue a run. The action supports no resource-level permissions, so it takes `*`.
      new PolicyStatement({
        sid: 'ListActiveRunsForSkip',
        effect: Effect.ALLOW,
        actions: ['ssm:DescribeAutomationExecutions'],
        resources: ['*'],
      }),
      // ...and reads each earlier run's inputs, so only a run on the same approval terms holds this one back.
      new PolicyStatement({
        sid: 'ReadActiveRunInputsForSkip',
        effect: Effect.ALLOW,
        actions: ['ssm:GetAutomationExecution'],
        resources: [`${this.ssmArnPrefix()}:automation-execution/*`],
      }),
    ];
  }

  private releaseAutomationStatements(): PolicyStatement[] {
    return [
      this.containmentPolicyStatement('DetachContainmentPolicyOnly', 'iam:DetachRolePolicy'),
      this.containmentTagStatement('UntagContainmentTimeOnly', 'iam:UntagRole'),
      new PolicyStatement({
        sid: 'ReadRoleForReleaseGate',
        effect: Effect.ALLOW,
        actions: ['iam:GetRole'],
        resources: [this.props.executionRoleArn],
      }),
    ];
  }

  /**
   * Allows attaching or detaching the containment policy, and no other, on the execution role.
   * iam:PolicyARN pins it to the one fixed policy, which is why containment uses a managed policy:
   * iam:PutRolePolicy has no condition on the policy document it writes.
   */
  private containmentPolicyStatement(sid: string, action: string): PolicyStatement {
    return new PolicyStatement({
      sid,
      effect: Effect.ALLOW,
      actions: [action],
      resources: [this.props.executionRoleArn],
      conditions: { ArnEquals: { 'iam:PolicyARN': this.containmentPolicy.managedPolicyArn } },
    });
  }

  /** Allows writing or removing the containment tag, and no other tag, on the execution role. */
  private containmentTagStatement(sid: string, action: string): PolicyStatement {
    return new PolicyStatement({
      sid,
      effect: Effect.ALLOW,
      actions: [action],
      resources: [this.props.executionRoleArn],
      conditions: { 'ForAllValues:StringEquals': { 'aws:TagKeys': [CONTAINMENT_TAG_KEY] } },
    });
  }

  private automationRole(verb: Verb): MdaaRole {
    return verb === 'contain' ? this.containAutomationRole : this.releaseAutomationRole;
  }

  private runbookName(verb: Verb): string {
    const name = this.props.naming
      .withResourceType(MdaaResourceType.SSM_DOCUMENT)
      .resourceName(`agentcore-${verb}-${this.props.runtimeName}`, 128);
    const reserved = RESERVED_DOCUMENT_NAME_PREFIXES.find(prefix => name.toLowerCase().startsWith(prefix));
    if (reserved) {
      throw new Error(
        `The ${verb} runbook name "${name}" starts with "${reserved}", which AWS reserves as an SSM document name ` +
          `prefix. Change the naming org, or set containment.enabled: false.`,
      );
    }
    return name;
  }

  private createRunbook(id: string, name: string, content: object): ssm.CfnDocument {
    return new ssm.CfnDocument(this, id, {
      name,
      documentType: 'Automation',
      documentFormat: 'JSON',
      // A named document cannot be replaced in place; NewVersion updates it and makes the new version default.
      updateMethod: 'NewVersion',
      content,
    });
  }

  private publish(name: string, value: string): MdaaParamAndOutput {
    return new MdaaParamAndOutput(this, {
      resourceType: 'agentRuntime',
      resourceId: this.props.runtimeName,
      name,
      value,
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
    });
  }

  private scriptStep(options: ScriptStepOptions): { [key: string]: unknown } {
    const { file, payload, ...step } = options;
    return {
      ...step,
      action: EXECUTE_SCRIPT_ACTION,
      inputs: {
        Runtime: AUTOMATION_SCRIPT_RUNTIME,
        Handler: 'handler',
        Script: readFileSync(join(__dirname, '..', 'src', 'automation', 'containment', file), 'utf-8'),
        InputPayload: payload,
      },
    };
  }

  private iamStep(options: IamStepOptions): { [key: string]: unknown } {
    const { api, inputs, ...step } = options;
    return { ...step, action: EXECUTE_AWS_API_ACTION, inputs: { Service: 'iam', Api: api, ...inputs } };
  }

  private resolveRoleStep(): { [key: string]: unknown } {
    return this.scriptStep({
      name: RESOLVE_ROLE_STEP,
      onFailure: 'Abort',
      file: 'resolve_role_name.py',
      payload: { RoleArn: this.props.executionRoleArn },
      outputs: [payloadOutput('RoleName', 'String')],
    });
  }

  private assumeRoleParameter(verb: Verb): { [key: string]: unknown } {
    return {
      type: 'AWS::IAM::Role::Arn',
      description: `Role the automation runs as. Defaults to the module-created ${verb} automation role.`,
      default: this.automationRole(verb).roleArn,
    };
  }

  private runbookDescription(title: string, summary: string): string {
    return [
      `# ${title}`,
      '',
      summary,
      '',
      `* Runtime: ${this.props.runtimeArn}`,
      `* Execution role: ${this.props.executionRoleArn}`,
      `* Containment policy: ${this.containmentPolicy.managedPolicyArn}`,
    ].join('\n');
  }

  private containRunbookContent(): object {
    return {
      schemaVersion: '0.3',
      description: this.runbookDescription(
        'Contain a Bedrock AgentCore runtime',
        'Attaches the containment policy to the execution role. Every AWS call made with the role is then denied, ' +
          "except log writes to the runtime's own log groups. Running sessions fail at their next AWS call, as do " +
          'new sessions, and credentials copied out of a session are denied too. It stops neither callers nor ' +
          'session billing. With SkipIfContained, a run on a role that is already contained only stops SessionIds.',
      ),
      assumeRole: '{{ AutomationAssumeRole }}',
      parameters: this.containParameters(),
      mainSteps: this.containSteps(),
      outputs: ['RecordContainmentTime.ContainedAt'],
    };
  }

  private containParameters(): { [key: string]: unknown } {
    const [defaultQualifier] = this.props.qualifiers;
    return {
      AutomationAssumeRole: this.assumeRoleParameter('contain'),
      SessionIds: {
        type: 'StringList',
        description: '(Optional) IDs of running sessions to stop once the policy is attached.',
        default: [],
      },
      Qualifier: {
        type: 'String',
        description: 'Endpoint the SessionIds run under.',
        default: defaultQualifier,
        allowedValues: this.props.qualifiers,
      },
      ...this.approvalParameters('contain'),
      SkipIfContained: {
        type: BOOLEAN_TYPE,
        description:
          'When true and the containment policy is already attached, skips approval, the attach and the ' +
          'containment tag, so the release gate is not pushed out; SessionIds are still stopped. With Approvers, ' +
          'it also skips while an earlier run with SkipIfContained and the same Approvers and ' +
          'MinRequiredApprovals is still pending, in progress or waiting, so runs do not pile up waiting for ' +
          'approval. Set by the auto-contain rule. Leave false by hand, so the run moves the containment time forward.',
        default: false,
      },
    };
  }

  private containSteps(): { [key: string]: unknown }[] {
    return [
      this.resolveRoleStep(),
      ...this.skipIfContainedSteps({
        name: 'CheckContained',
        next: CHECK_APPROVERS_STEP,
        skipIfEarlierRunActive: true,
      }),
      ...this.approvalSteps(
        ATTACH_STEP,
        `Approve containment of Bedrock AgentCore runtime ${this.props.runtimeArn}. Every AWS call made with its execution role will be denied until release.`,
      ),
      // Executions queued behind the first approval find the role contained once they are approved.
      ...this.skipIfContainedSteps({ name: 'RecheckContained', next: ATTACH_STEP, skipIfEarlierRunActive: false }),
      this.iamStep({
        name: ATTACH_STEP,
        onFailure: 'Abort',
        api: 'AttachRolePolicy',
        inputs: { RoleName: EXECUTION_ROLE_NAME, PolicyArn: this.containmentPolicy.managedPolicyArn },
      }),
      // The role is already contained at this point, so a tagging failure still stops sessions
      // before the execution reports Failed. Without the tag, release requires Force.
      this.scriptStep({
        name: 'RecordContainmentTime',
        onFailure: `step:${STOP_SESSIONS_STEP}`,
        file: 'record_containment.py',
        payload: { RoleName: EXECUTION_ROLE_NAME, TagKey: CONTAINMENT_TAG_KEY },
        outputs: [payloadOutput('ContainedAt', 'String')],
      }),
      // Not critical: the role is contained whether or not every session stopped. The step's
      // failure message names the sessions it could not stop.
      this.scriptStep({
        name: STOP_SESSIONS_STEP,
        isCritical: false,
        onFailure: 'Continue',
        isEnd: true,
        file: 'stop_sessions.py',
        payload: { SessionIds: '{{ SessionIds }}', RuntimeArn: this.props.runtimeArn, Qualifier: '{{ Qualifier }}' },
      }),
    ];
  }

  /**
   * Checks whether this run should change nothing, then branches on it. With `SkipIfContained` and the
   * containment policy already attached, the run goes straight to stopping sessions, so repeated triggers
   * neither queue approvals nor move the containment tag. Before approval (`skipIfEarlierRunActive`), a run
   * with `Approvers` also skips while an earlier run on the same approval terms is still active, so matches
   * before the first approval do not each queue a run; after approval only containment counts, so an approved
   * run is never held back by another one still waiting. A failed check continues to `next`, since containing
   * again is the safe direction.
   */
  private skipIfContainedSteps(options: {
    /** The check step's name; its branch is `BranchOn<name>`. */
    name: string;
    /** The step to continue to when the run should go on, or when the check fails. */
    next: string;
    /** Whether an earlier active run on the same approval terms also makes this run skip. */
    skipIfEarlierRunActive: boolean;
  }): { [key: string]: unknown }[] {
    const { name, next, skipIfEarlierRunActive } = options;
    return [
      this.scriptStep({
        name,
        onFailure: `step:${next}`,
        file: SKIP_IF_CONTAINED_SCRIPT,
        payload: {
          RoleName: EXECUTION_ROLE_NAME,
          PolicyArn: this.containmentPolicy.managedPolicyArn,
          SkipIfContained: '{{ SkipIfContained }}',
          SkipIfEarlierRunActive: skipIfEarlierRunActive,
          Approvers: '{{ Approvers }}',
          MinRequiredApprovals: '{{ MinRequiredApprovals }}',
          DocumentName: this.containRunbookName,
          ExecutionId: '{{ automation:EXECUTION_ID }}',
        },
        outputs: [payloadOutput('Skip', BOOLEAN_TYPE)],
      }),
      {
        name: `BranchOn${name}`,
        action: 'aws:branch',
        inputs: {
          Choices: [{ NextStep: STOP_SESSIONS_STEP, Variable: `{{ ${name}.Skip }}`, BooleanEquals: true }],
          Default: next,
        },
      },
    ];
  }

  /** The `Approvers` and `MinRequiredApprovals` inputs, built the same way for both runbooks. */
  private approvalParameters(verb: Verb): { [key: string]: unknown } {
    const gated = verb === 'contain' ? 'the policy is attached' : 'the policy is detached';
    const withoutApproval = verb === 'contain' ? 'contain immediately' : 'release without approval';
    return {
      Approvers: {
        type: 'StringList',
        description:
          `(Optional) Principals who may approve before ${gated}: IAM role ARNs, assumed-role ARNs, IAM user ` +
          `ARNs or IAM user names, at most 10. Leave empty to ${withoutApproval}.`,
        default: [],
      },
      MinRequiredApprovals: {
        type: 'Integer',
        description:
          `Approvals required before ${gated}, each from a different approver; at most the number of ` +
          'Approvers. Ignored when Approvers is empty.',
        default: 1,
      },
    };
  }

  /**
   * Waits for `MinRequiredApprovals` of `Approvers` when any are named, then continues with the step after
   * `WaitForApproval`; with no approvers it goes straight to `next`. `aws:branch` cannot test a `StringList`
   * for emptiness, so a script step turns it into a boolean first.
   */
  private approvalSteps(next: string, message: string): { [key: string]: unknown }[] {
    return [
      this.scriptStep({
        name: CHECK_APPROVERS_STEP,
        file: 'has_approvers.py',
        payload: { Approvers: '{{ Approvers }}' },
        outputs: [payloadOutput('HasApprovers', BOOLEAN_TYPE)],
      }),
      {
        name: 'BranchOnApprovers',
        action: 'aws:branch',
        inputs: {
          Choices: [
            {
              NextStep: 'WaitForApproval',
              Variable: `{{ ${CHECK_APPROVERS_STEP}.HasApprovers }}`,
              BooleanEquals: true,
            },
          ],
          Default: next,
        },
      },
      {
        name: 'WaitForApproval',
        action: 'aws:approve',
        onFailure: 'Abort',
        inputs: {
          Approvers: '{{ Approvers }}',
          MinRequiredApprovals: '{{ MinRequiredApprovals }}',
          Message: message,
        },
      },
    ];
  }

  private releaseGateStep(name: string): { [key: string]: unknown } {
    return this.scriptStep({
      name,
      onFailure: 'Abort',
      file: 'release_gate.py',
      payload: {
        RoleName: EXECUTION_ROLE_NAME,
        TagKey: CONTAINMENT_TAG_KEY,
        MaxLifetimeSeconds: this.props.maxLifetimeSeconds,
        Force: '{{ Force }}',
      },
      outputs: [payloadOutput('GateStatus', 'String')],
    });
  }

  private releaseRunbookContent(): object {
    return {
      schemaVersion: '0.3',
      description: this.runbookDescription(
        'Release a contained Bedrock AgentCore runtime',
        'Detaches the containment policy from the execution role and removes the containment tag. Refuses ' +
          `until the release gate has passed: the containment time, plus the runtime's maxLifetime ` +
          `(${formatHours(this.props.maxLifetimeSeconds)}), plus the role's MaxSessionDuration. Until then, a ` +
          'session that was running at containment may still hold credentials that would work again on release. ' +
          'Sessions started or resumed while contained are not covered, so block new invocations before relying ' +
          'on the gate. With Approvers, it also waits for MinRequiredApprovals of them, and checks the gate again ' +
          'once approved; Force skips the gate, not the approval.',
      ),
      assumeRole: '{{ AutomationAssumeRole }}',
      parameters: {
        AutomationAssumeRole: this.assumeRoleParameter('release'),
        Force: {
          type: BOOLEAN_TYPE,
          description:
            "Skips the release gate. Use only after stopping the live sessions by ID and revoking the role's " +
            'active sessions.',
          default: false,
        },
        ...this.approvalParameters('release'),
      },
      mainSteps: [
        this.resolveRoleStep(),
        // Checked first so approvers are not asked to approve a release that would be refused.
        this.releaseGateStep('CheckReleaseGate'),
        ...this.approvalSteps(
          DETACH_STEP,
          `Approve release of Bedrock AgentCore runtime ${this.props.runtimeArn}. Its execution role's AWS calls will be allowed again.`,
        ),
        // Checked again because the role may have been contained afresh, moving the gate, during approval.
        this.releaseGateStep('RecheckReleaseGate'),
        this.iamStep({
          name: DETACH_STEP,
          onFailure: 'Abort',
          api: 'DetachRolePolicy',
          inputs: { RoleName: EXECUTION_ROLE_NAME, PolicyArn: this.containmentPolicy.managedPolicyArn },
        }),
        this.iamStep({
          name: 'RemoveContainmentTag',
          isEnd: true,
          api: 'UntagRole',
          inputs: { RoleName: EXECUTION_ROLE_NAME, TagKeys: [CONTAINMENT_TAG_KEY] },
        }),
      ],
      outputs: ['CheckReleaseGate.GateStatus'],
    };
  }

  /**
   * Creates the policy for the principals allowed to start one runbook: customers attach it to their own
   * roles, and the auto-contain rule's target role holds the contain one. It passes only that runbook's
   * automation role, so the contain grant cannot be used to release.
   */
  private createResponderPolicy(verb: Verb, runbookName: string, runbookParam: MdaaParamAndOutput): MdaaManagedPolicy {
    const policy = new MdaaManagedPolicy(this, `${capitalize(verb)}ResponderPolicy`, {
      naming: this.props.naming,
      managedPolicyName: `agentcore-${verb}-responder-${this.props.runtimeName}`,
      description: `Grants starting the ${verb} runbook of Bedrock AgentCore Runtime ${this.props.runtimeName}`,
      document: new PolicyDocument({ statements: this.responderStatements(verb, runbookName, runbookParam) }),
    });
    MdaaNagSuppressions.addCodeResourceSuppressions(policy, [
      {
        id: 'AwsSolutions-IAM5',
        reason:
          'ssm:StartAutomationExecution, ssm:GetAutomationExecution and ssm:DescribeAutomationStepExecutions require ' +
          'the automation-execution resource, ' +
          'whose ID is generated when the execution starts, so it cannot be named in advance; the runbook itself is ' +
          'pinned by its document and automation-definition ARNs, with :* covering its versions. ' +
          `See ${SSM_SERVICE_AUTHORIZATION_URL}`,
        appliesTo: [
          { regex: String.raw`/^Resource::arn:.+:ssm:.+:automation-execution\/\*$/` },
          { regex: String.raw`/^Resource::arn:.+:ssm:.+:automation-definition\/.+:\*$/` },
        ],
      },
    ]);
    return policy;
  }

  private responderStatements(verb: Verb, runbookName: string, runbookParam: MdaaParamAndOutput): PolicyStatement[] {
    const ssmArnPrefix = this.ssmArnPrefix();
    const automationExecutions = `${ssmArnPrefix}:automation-execution/*`;
    return [
      new PolicyStatement({
        sid: 'StartRunbook',
        effect: Effect.ALLOW,
        actions: ['ssm:StartAutomationExecution'],
        resources: [
          `${ssmArnPrefix}:automation-definition/${runbookName}:*`,
          `${ssmArnPrefix}:document/${runbookName}`,
          automationExecutions,
        ],
      }),
      new PolicyStatement({
        sid: 'PassAutomationRole',
        effect: Effect.ALLOW,
        actions: ['iam:PassRole'],
        resources: [this.automationRole(verb).roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'ssm.amazonaws.com' } },
      }),
      new PolicyStatement({
        sid: 'LookUpRunbook',
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        resources: [`${ssmArnPrefix}:parameter${runbookParam.paramName}`],
      }),
      // The console reads the document before it can start it; DescribeDocumentParameters is console-only.
      new PolicyStatement({
        sid: 'ReadRunbook',
        effect: Effect.ALLOW,
        actions: ['ssm:DescribeDocument', 'ssm:GetDocument', 'ssm:DescribeDocumentParameters'],
        resources: [`${ssmArnPrefix}:document/${runbookName}`],
      }),
      new PolicyStatement({
        sid: 'ConfirmExecution',
        effect: Effect.ALLOW,
        actions: ['ssm:GetAutomationExecution', 'ssm:DescribeAutomationStepExecutions'],
        resources: [automationExecutions],
      }),
      new PolicyStatement({
        sid: 'ConfirmContainment',
        effect: Effect.ALLOW,
        actions: ['iam:ListAttachedRolePolicies'],
        resources: [this.props.executionRoleArn],
      }),
    ];
  }
}
