/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Aws, Stack } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import {
  AUTO_CONTAIN_ERROR_CODES,
  BedrockAgentcoreRuntimeL3Construct,
  BedrockAgentcoreRuntimeL3ConstructProps,
  DEFAULT_AUTO_CONTAIN_EVENT_SOURCES,
  DEFAULT_AUTO_CONTAIN_GUARDDUTY_MIN_SEVERITY,
  resolveAutoContainEventSources,
  resolveAutoContainGuardDutyMinSeverity,
  MAX_AUTO_CONTAIN_ALARMS,
  MAX_AUTO_CONTAIN_APPROVERS,
  RuntimeAutoContainment,
  validateAutoContainAlarms,
  validateAutoContainApprovers,
  validateAutoContainMinApprovals,
  validateAutoContainPolicyOverlap,
  validateAutoContainRegion,
  validateAutoContainSignals,
} from '../lib';

type Resource = { Properties: Record<string, unknown> };
type RuleTarget = { Arn: unknown; Id: string; RoleArn?: unknown; Input?: string; InputTransformer?: unknown };

const APPROVER = 'arn:aws:iam::123456789012:role/security-lead';
const SECOND_APPROVER = 'arn:aws:iam::123456789012:role/incident-lead';
const EXISTING_ROLE_ARN = 'arn:aws:iam::123456789012:role/existing-agent-role';
const EXISTING_TOPIC_ARN = 'arn:aws:sns:test-region:test-account:agentcore-alerts';

function synthIn(
  stackFor: (testApp: MdaaTestApp) => Stack,
  props: Partial<BedrockAgentcoreRuntimeL3ConstructProps>,
): { template: Template; stack: Stack } {
  const testApp = new MdaaTestApp();
  const stack = stackFor(testApp);
  new BedrockAgentcoreRuntimeL3Construct(stack, 'runtime', {
    agentRuntimeName: 'auto-runtime',
    agentRuntimeArtifact: {
      containerConfiguration: { containerUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/my-runtime:latest' },
    },
    networkConfiguration: { securityGroups: ['sg-12345678'], subnets: ['subnet-12345678'] },
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    ...props,
  });
  return { template: Template.fromStack(stack), stack };
}

function synth(props: Partial<BedrockAgentcoreRuntimeL3ConstructProps> = {}): { template: Template; stack: Stack } {
  return synthIn(testApp => testApp.testStack, props);
}

function logicalId(template: Template, type: string, idFragment: string): string {
  const match = Object.keys(template.findResources(type)).find(id => id.includes(idFragment));
  if (!match) {
    throw new Error(`No ${type} with logical ID containing ${idFragment}`);
  }
  return match;
}

function properties(template: Template, type: string, idFragment: string): Record<string, unknown> {
  return (template.findResources(type)[logicalId(template, type, idFragment)] as Resource).Properties;
}

function rule(template: Template): Record<string, unknown> {
  return properties(template, 'AWS::Events::Rule', 'AutoContainment');
}

function targets(template: Template): RuleTarget[] {
  return rule(template).Targets as RuleTarget[];
}

const GUARDDUTY_SOURCE = 'aws.guardduty';
const TARGET_ROLE = 'AutoContainmentTargetRole';
const SSM_PARAMETER = 'AWS::SSM::Parameter';
const NETWORK_ACCOUNT = '111122223333';
const DNS_ALARM = 'dns-firewall-block-agent';
const DNS_ALARM_ENTRY = { account: NETWORK_ACCOUNT, alarmName: DNS_ALARM };
const OTHER_ALARM_ENTRY = { account: '444455556666', alarmName: 'agent-error-rate' };

/**
 * The auto-contain resources a block with only the denied-calls signal created before `guardDuty` and `alarms`
 * existed, with an alarms topic. A changed ID would replace a deployed resource.
 */
const EXISTING_AUTO_CONTAIN_LOGICAL_IDS = [
  'runtimeAutoContainmentFailedInvocationsAlarmalarmagentcoreautocontainfailedautoruntimearnssmAFD02EF6',
  'runtimeAutoContainmentFailedInvocationsAlarmalarmagentcoreautocontainfailedautoruntimenamessm83B022FE',
  'runtimeAutoContainmentFailedInvocationsAlarmB4830704',
  'runtimeAutoContainmentRule82F3724D',
  'runtimeAutoContainmentRuleeventbridgeruleautocontainautoruntimearnssmC74F05B3',
  'runtimeAutoContainmentRuleeventbridgeruleautocontainautoruntimenamessm17C7C838',
  'runtimeAutoContainmentRuleNotificationRoleDB1E8B88',
  'runtimeAutoContainmentRuleNotificationRoleDefaultPolicy2DE4DFF7',
  'runtimeAutoContainmentRuleNotificationRoleroleagentcoreautocontainnotifyautoruntimearnssmD7135F46',
  'runtimeAutoContainmentRuleNotificationRoleroleagentcoreautocontainnotifyautoruntimeidssmE7A25652',
  'runtimeAutoContainmentRuleNotificationRoleroleagentcoreautocontainnotifyautoruntimenamessm1DC5D616',
  'runtimeAutoContainmentTargetRoleE73A7509',
  'runtimeAutoContainmentTargetRoleroleagentcoreautocontainautoruntimearnssm032839D0',
  'runtimeAutoContainmentTargetRoleroleagentcoreautocontainautoruntimeidssm8E9C23D2',
  'runtimeAutoContainmentTargetRoleroleagentcoreautocontainautoruntimenamessmD360EFED',
];

/** Every auto-contain rule, keyed by logical ID. */
function autoContainRules(template: Template): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(template.findResources('AWS::Events::Rule'))
      .filter(([id]) => id.includes('AutoContainment'))
      .map(([id, resource]) => [id, (resource as Resource).Properties]),
  );
}

/** The auto-contain rule whose event pattern names the source. */
function ruleWithSource(template: Template, source: string): Record<string, unknown> {
  const match = Object.values(autoContainRules(template)).find(props =>
    JSON.stringify((props.EventPattern as { source: unknown }).source).includes(source),
  );
  if (!match) {
    throw new Error(`No auto-contain rule matching source ${source}`);
  }
  return match;
}

/** The alarm rules, keyed by the alarm name each matches. */
function alarmRules(template: Template): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.values(autoContainRules(template))
      .filter(props => JSON.stringify(props.EventPattern).includes('aws.cloudwatch'))
      .map(props => [(props.EventPattern as { detail: { alarmName: string[] } }).detail.alarmName[0], props]),
  );
}

function containInput(ruleProps: Record<string, unknown>): unknown {
  const [contain] = ruleProps.Targets as RuleTarget[];
  return JSON.parse(String(contain.Input));
}

function warnings(stack: Stack, pattern: string): unknown[] {
  return Annotations.fromStack(stack).findWarning('*', Match.stringLikeRegexp(pattern));
}

describe('Runtime auto-containment', () => {
  describe('Runtime without containment.autoContain', () => {
    test('creates no auto-contain rule or target role', () => {
      const { template } = synth();
      template.resourceCountIs('AWS::Events::Rule', 0);
      expect(Object.keys(template.findResources('AWS::IAM::Role'))).not.toEqual(
        expect.arrayContaining([expect.stringContaining('AutoContainment')]),
      );
    });
  });

  describe('Runtime with containment.autoContain and no eventSources', () => {
    let template: Template;
    let stack: Stack;
    let executionRoleId: string;
    let targetRoleId: string;

    beforeAll(() => {
      ({ template, stack } = synth({ containment: { autoContain: {} } }));
      executionRoleId = logicalId(template, 'AWS::IAM::Role', 'RuntimeRole');
      targetRoleId = logicalId(template, 'AWS::IAM::Role', TARGET_ROLE);
    });

    test("matches only the execution role's denied calls to the default sources", () => {
      expect(rule(template).EventPattern).toEqual({
        source: [{ prefix: 'aws.' }],
        'detail-type': ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: DEFAULT_AUTO_CONTAIN_EVENT_SOURCES,
          errorCode: AUTO_CONTAIN_ERROR_CODES,
          userIdentity: { sessionContext: { sessionIssuer: { arn: [{ 'Fn::GetAtt': [executionRoleId, 'Arn'] }] } } },
        },
      });
      expect(DEFAULT_AUTO_CONTAIN_EVENT_SOURCES).toEqual([
        'ec2.amazonaws.com',
        'cloudtrail.amazonaws.com',
        'guardduty.amazonaws.com',
      ]);
    });

    test('matches only AWS-produced events, since no PutEvents call can set an aws. source', () => {
      expect((rule(template).EventPattern as { source: unknown }).source).toEqual([{ prefix: 'aws.' }]);
    });

    test('also matches read-only management events', () => {
      expect(rule(template).State).toBe('ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS');
    });

    test("starts the contain runbook's default version as the target role, with SkipIfContained", () => {
      const containRunbookId = logicalId(template, 'AWS::SSM::Document', 'ContainRunbook');
      expect(targets(template)).toHaveLength(1);
      const [contain] = targets(template);
      expect(contain.Arn).toEqual({
        'Fn::Join': [
          '',
          [
            'arn:test-partition:ssm:test-region:test-account:automation-definition/',
            { Ref: containRunbookId },
            ':$DEFAULT',
          ],
        ],
      });
      expect(contain.RoleArn).toEqual({ 'Fn::GetAtt': [targetRoleId, 'Arn'] });
      expect(JSON.parse(String(contain.Input))).toEqual({ SkipIfContained: ['true'] });
    });

    test('trusts EventBridge only for this rule in this account', () => {
      const ruleName = rule(template).Name as string;
      expect(properties(template, 'AWS::IAM::Role', TARGET_ROLE).AssumeRolePolicyDocument).toEqual({
        Version: '2012-10-17',
        Statement: [
          {
            Action: 'sts:AssumeRole',
            Effect: 'Allow',
            Principal: { Service: 'events.amazonaws.com' },
            Condition: {
              StringEquals: {
                'aws:SourceAccount': 'test-account',
                'aws:SourceArn': `arn:test-partition:events:test-region:test-account:rule/${ruleName}`,
              },
            },
          },
        ],
      });
    });

    test('gives the target role only the contain responder policy', () => {
      const responderId = logicalId(template, 'AWS::IAM::ManagedPolicy', 'ContainmentContainResponderPolicy');
      const role = properties(template, 'AWS::IAM::Role', TARGET_ROLE);
      expect(role.ManagedPolicyArns).toEqual([{ Ref: responderId }]);
      expect(role.Policies).toBeUndefined();
    });

    test('warns that nobody is notified without an alarms topic, and creates no delivery role or alarm', () => {
      expect(warnings(stack, 'autoContain has no alarms topic')).toHaveLength(1);
      template.resourceCountIs('AWS::CloudWatch::Alarm', 0);
      expect(Object.keys(template.findResources('AWS::IAM::Role'))).not.toEqual(
        expect.arrayContaining([expect.stringContaining('NotificationRole')]),
      );
    });

    test('publishes the rule name and ARN to SSM', () => {
      const names = Object.values(template.findResources(SSM_PARAMETER)).map(p => String(p.Properties.Name));
      expect(names).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/eventbridge-rule\/autocontain-auto-runtime\/name$/),
          expect.stringMatching(/eventbridge-rule\/autocontain-auto-runtime\/arn$/),
        ]),
      );
    });
  });

  describe('Runtime with createParams: false', () => {
    test('publishes no auto-contain SSM parameters', () => {
      const { template } = synth({ createParams: false, containment: { autoContain: {} } });
      const names = Object.values(template.findResources(SSM_PARAMETER)).map(p => String(p.Properties.Name));
      expect(names.filter(n => n.includes('autocontain'))).toEqual([]);
    });
  });

  describe('Runtime with approvers and a created alarms topic', () => {
    let template: Template;
    let stack: Stack;

    beforeAll(() => {
      ({ template, stack } = synth({
        alarms: { throttleCountThreshold: 100, createNotificationTopic: true },
        containment: { autoContain: { approvers: [APPROVER] } },
      }));
    });

    test('passes the approvers to contain', () => {
      expect(JSON.parse(String(targets(template)[0].Input))).toEqual({
        SkipIfContained: ['true'],
        Approvers: [APPROVER],
      });
    });

    test('notifies the alarms topic through its own delivery role, naming the approvers', () => {
      const topicId = logicalId(template, 'AWS::SNS::Topic', '');
      const deliveryRoleId = logicalId(template, 'AWS::IAM::Role', 'AutoContainmentRuleNotificationRole');
      const notify = targets(template)[1];
      expect(notify.Arn).toEqual({ Ref: topicId });
      expect(notify.RoleArn).toEqual({ 'Fn::GetAtt': [deliveryRoleId, 'Arn'] });
      expect(notify.RoleArn).not.toEqual(targets(template)[0].RoleArn);
      expect(JSON.stringify(notify.InputTransformer)).toContain(`waits for 1 approval(s) from: ${APPROVER}`);
      // Later matches fold into the run already waiting, so approvers should not expect one request per message.
      expect(JSON.stringify(notify.InputTransformer)).toContain('one approval covers them all');
    });

    test('lets the delivery role publish to the topic and use its key, and trusts it only for this rule', () => {
      const topicId = logicalId(template, 'AWS::SNS::Topic', '');
      const deliveryRoleId = logicalId(template, 'AWS::IAM::Role', 'AutoContainmentRuleNotificationRole');
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: [{ Ref: deliveryRoleId }],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({ Action: 'sns:Publish', Resource: { Ref: topicId } }),
            Match.objectLike({ Action: ['kms:Decrypt', 'kms:GenerateDataKey*'] }),
          ]),
        },
      });
      const trust = properties(template, 'AWS::IAM::Role', 'AutoContainmentRuleNotificationRole')
        .AssumeRolePolicyDocument as { Statement: { Condition: unknown }[] };
      expect(trust.Statement[0].Condition).toEqual({
        StringEquals: {
          'aws:SourceAccount': 'test-account',
          'aws:SourceArn': `arn:test-partition:events:test-region:test-account:rule/${rule(template).Name}`,
        },
      });
    });

    test("suppresses only the delivery role's inline-policy findings", () => {
      const deliveryRoleId = logicalId(template, 'AWS::IAM::Role', 'AutoContainmentRuleNotificationRole');
      const metadata = template.findResources('AWS::IAM::Role')[deliveryRoleId].Metadata as {
        cdk_nag: { rules_to_suppress: { id: string }[] };
      };
      expect(metadata.cdk_nag.rules_to_suppress.map(r => r.id)).toEqual([
        'NIST.800.53.R5-IAMNoInlinePolicy',
        'HIPAA.Security-IAMNoInlinePolicy',
        'PCI.DSS.321-IAMNoInlinePolicy',
        'AwsSolutions-IAM5',
      ]);
      const ruleResource = template.findResources('AWS::Events::Rule')[
        logicalId(template, 'AWS::Events::Rule', 'AutoContainment')
      ] as { Metadata?: unknown };
      expect(ruleResource.Metadata).toBeUndefined();
    });

    test("alarms on the rule's failed invocations to the alarms topic", () => {
      const topicId = logicalId(template, 'AWS::SNS::Topic', '');
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        Namespace: 'AWS/Events',
        MetricName: 'FailedInvocations',
        Dimensions: [{ Name: 'RuleName', Value: { Ref: logicalId(template, 'AWS::Events::Rule', 'AutoContainment') } }],
        Statistic: 'Sum',
        Threshold: 0,
        ComparisonOperator: 'GreaterThanThreshold',
        TreatMissingData: 'notBreaching',
        AlarmActions: [{ Ref: topicId }],
      });
    });

    test('does not warn about notification', () => {
      expect(warnings(stack, 'autoContain (has no alarms topic|notifies the existing)')).toHaveLength(0);
    });
  });

  describe('Runtime with an existing alarms topic', () => {
    test('notifies it and warns about a CMK-encrypted topic', () => {
      const { template, stack } = synth({
        alarms: { throttleCountThreshold: 100, notificationTopicArn: EXISTING_TOPIC_ARN },
        containment: { autoContain: {} },
      });
      expect(targets(template)[1].Arn).toBe(EXISTING_TOPIC_ARN);
      expect(JSON.stringify(targets(template)[1].InputTransformer)).toContain('without approval');
      template.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmActions: [EXISTING_TOPIC_ARN] });
      expect(warnings(stack, `notifies the existing SNS topic ${EXISTING_TOPIC_ARN}.*CMK-encrypted`)).toHaveLength(1);
    });
  });

  describe('Runtime with eventBridgeAlerts and auto-containment on one alarms topic', () => {
    const alertRules = {
      'auth-failure': { errorCodes: ['AccessDeniedException'] },
      'config-change': { eventNames: ['UpdateAgentRuntime'] },
    };

    /** The SNS targets of every rule: the two alert rules' and the auto-contain rule's, not its runbook's. */
    function topicTargets(template: Template): RuleTarget[] {
      return Object.values(template.findResources('AWS::Events::Rule'))
        .flatMap(resource => (resource as Resource).Properties.Targets as RuleTarget[])
        .filter(target => !JSON.stringify(target.Arn).includes('automation-definition'));
    }

    test('an existing topic is imported once and notified by every rule through its own delivery role', () => {
      const { template, stack } = synth({
        alarms: { throttleCountThreshold: 100, notificationTopicArn: EXISTING_TOPIC_ARN },
        eventBridgeAlerts: { rules: alertRules },
        containment: { autoContain: {} },
      });
      template.resourceCountIs('AWS::Events::Rule', 3);
      const notify = topicTargets(template);
      expect(notify.map(target => target.Arn)).toEqual([EXISTING_TOPIC_ARN, EXISTING_TOPIC_ARN, EXISTING_TOPIC_ARN]);
      expect(new Set(notify.map(target => JSON.stringify(target.RoleArn))).size).toBe(3);
      expect(warnings(stack, `eventBridgeAlerts notifies the existing SNS topic ${EXISTING_TOPIC_ARN}`)).toHaveLength(
        1,
      );
      expect(
        warnings(stack, `containment.autoContain notifies the existing SNS topic ${EXISTING_TOPIC_ARN}`),
      ).toHaveLength(1);
    });

    test('a created topic is notified by every rule through its own delivery role', () => {
      const { template, stack } = synth({
        alarms: { throttleCountThreshold: 100, createNotificationTopic: true },
        eventBridgeAlerts: { rules: alertRules },
        containment: { autoContain: {} },
      });
      template.resourceCountIs('AWS::SNS::Topic', 1);
      const topicId = logicalId(template, 'AWS::SNS::Topic', '');
      const notify = topicTargets(template);
      expect(notify.map(target => target.Arn)).toEqual([{ Ref: topicId }, { Ref: topicId }, { Ref: topicId }]);
      expect(new Set(notify.map(target => JSON.stringify(target.RoleArn))).size).toBe(3);
      expect(warnings(stack, 'notifies the existing SNS topic')).toHaveLength(0);
    });
  });

  describe('Runtime with eventSources', () => {
    test('matches exactly those sources, none of the defaults', () => {
      const { template } = synth({
        containment: { autoContain: { eventSources: ['cloudformation.amazonaws.com', 'ec2.amazonaws.com'] } },
      });
      expect((rule(template).EventPattern as { detail: { eventSource: string[] } }).detail.eventSource).toEqual([
        'cloudformation.amazonaws.com',
        'ec2.amazonaws.com',
      ]);
    });
  });

  describe('Runtime with a referenced roleArn', () => {
    test('matches the referenced role and warns that any of its users can trigger containment', () => {
      const { template, stack } = synth({ roleArn: EXISTING_ROLE_ARN, containment: { autoContain: {} } });
      expect(JSON.stringify(rule(template).EventPattern)).toContain(EXISTING_ROLE_ARN);
      expect(
        warnings(stack, `denied call by any user of that role contains it.*cannot see the role's grants`),
      ).toHaveLength(1);
    });

    test("skips the grant check, since the module neither grants nor sees the referenced role's permissions", () => {
      expect(() =>
        synth({
          roleArn: EXISTING_ROLE_ARN,
          policies: [
            { policyDocument: { Statement: [{ Effect: 'Allow', Action: 'ec2:DescribeInstances', Resource: '*' }] } },
          ],
          containment: { autoContain: {} },
        }),
      ).not.toThrow();
    });
  });

  describe('Runtime with approvers written with surrounding spaces', () => {
    test('passes them to contain trimmed, as aws:approve matches them', () => {
      const { template } = synth({ containment: { autoContain: { approvers: [` ${APPROVER} `] } } });
      expect(JSON.parse(targets(template)[0].Input as string).Approvers).toEqual([APPROVER]);
    });
  });

  describe('Runtime with minRequiredApprovals', () => {
    test('passes it to contain with the approvers, and names it in the notification', () => {
      const second = 'arn:aws:iam::123456789012:role/second-approver';
      const { template } = synth({
        alarms: { throttleCountThreshold: 100, createNotificationTopic: true },
        containment: { autoContain: { approvers: [APPROVER, second], minRequiredApprovals: 2 } },
      });
      expect(JSON.parse(String(targets(template)[0].Input))).toEqual({
        SkipIfContained: ['true'],
        Approvers: [APPROVER, second],
        MinRequiredApprovals: ['2'],
      });
      expect(JSON.stringify(targets(template)[1].InputTransformer)).toContain('waits for 2 approval(s)');
    });
  });

  describe('Runtime with containment.autoContain.guardDuty: {}', () => {
    let template: Template;
    let executionRoleId: string;
    let targetRoleId: string;

    beforeAll(() => {
      ({ template } = synth({ containment: { autoContain: { guardDuty: {} } } }));
      executionRoleId = logicalId(template, 'AWS::IAM::Role', 'RuntimeRole');
      targetRoleId = logicalId(template, 'AWS::IAM::Role', TARGET_ROLE);
    });

    test("matches GuardDuty findings of severity 7 or more about the execution role's sessions", () => {
      expect(ruleWithSource(template, GUARDDUTY_SOURCE).EventPattern).toEqual({
        source: [GUARDDUTY_SOURCE],
        'detail-type': ['GuardDuty Finding'],
        detail: {
          severity: [{ numeric: ['>=', 7] }],
          resource: {
            accessKeyDetails: {
              principalId: [{ prefix: { 'Fn::Join': ['', [{ 'Fn::GetAtt': [executionRoleId, 'RoleId'] }, ':']] } }],
            },
          },
        },
      });
      expect(DEFAULT_AUTO_CONTAIN_GUARDDUTY_MIN_SEVERITY).toBe(7);
    });

    test('keeps the default rule state, which GuardDuty findings need no other for', () => {
      expect(ruleWithSource(template, GUARDDUTY_SOURCE).State).toBe('ENABLED');
    });

    test('keeps the denied-calls rule alongside it', () => {
      expect(Object.keys(autoContainRules(template))).toHaveLength(2);
      expect(rule(template).State).toBe('ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS');
    });

    test('starts contain with SkipIfContained through the shared target role', () => {
      const guardDuty = ruleWithSource(template, GUARDDUTY_SOURCE);
      const [contain] = guardDuty.Targets as RuleTarget[];
      expect(guardDuty.Targets).toHaveLength(1);
      expect(JSON.stringify(contain.Arn)).toContain('automation-definition');
      expect(contain.RoleArn).toEqual({ 'Fn::GetAtt': [targetRoleId, 'Arn'] });
      expect(containInput(guardDuty)).toEqual({ SkipIfContained: ['true'] });
      // Without a topic, the target role is the only auto-contain role, shared by both rules.
      expect(
        Object.keys(template.findResources('AWS::IAM::Role')).filter(id => id.includes('AutoContainment')),
      ).toEqual([targetRoleId]);
    });

    test('trusts EventBridge for both rules in this account, and no other', () => {
      const ruleNames = Object.values(autoContainRules(template)).map(props => props.Name as string);
      const trust = properties(template, 'AWS::IAM::Role', TARGET_ROLE).AssumeRolePolicyDocument as {
        Statement: { Condition: { StringEquals: Record<string, unknown> } }[];
      };
      expect(trust.Statement).toHaveLength(1);
      expect(trust.Statement[0].Condition.StringEquals['aws:SourceAccount']).toBe('test-account');
      expect(trust.Statement[0].Condition.StringEquals['aws:SourceArn']).toEqual(
        ruleNames.map(name => `arn:test-partition:events:test-region:test-account:rule/${name}`),
      );
    });

    test('publishes the GuardDuty rule name and ARN to SSM', () => {
      const names = Object.values(template.findResources(SSM_PARAMETER)).map(p => String(p.Properties.Name));
      expect(names).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/eventbridge-rule\/autocontain-guardduty-auto-runtime\/name$/),
          expect.stringMatching(/eventbridge-rule\/autocontain-guardduty-auto-runtime\/arn$/),
        ]),
      );
    });
  });

  describe('Runtime with guardDuty.minSeverity', () => {
    test.each([[4], [6.5]])('matches findings of severity %p or more', minSeverity => {
      const { template } = synth({ containment: { autoContain: { guardDuty: { minSeverity } } } });
      expect(
        (ruleWithSource(template, GUARDDUTY_SOURCE).EventPattern as { detail: { severity: unknown } }).detail.severity,
      ).toEqual([{ numeric: ['>=', minSeverity] }]);
    });
  });

  describe('Runtime with containment.autoContain.alarms', () => {
    let template: Template;
    let targetRoleId: string;

    beforeAll(() => {
      ({ template } = synth({ containment: { autoContain: { alarms: [DNS_ALARM_ENTRY, OTHER_ALARM_ENTRY] } } }));
      targetRoleId = logicalId(template, 'AWS::IAM::Role', TARGET_ROLE);
    });

    test('matches only ALARM state changes of the named alarm raised in the named account', () => {
      expect(alarmRules(template)[DNS_ALARM].EventPattern).toEqual({
        source: ['aws.cloudwatch'],
        'detail-type': ['CloudWatch Alarm State Change'],
        account: [NETWORK_ACCOUNT],
        detail: { alarmName: [DNS_ALARM], state: { value: ['ALARM'] } },
      });
      expect(alarmRules(template)[OTHER_ALARM_ENTRY.alarmName].EventPattern).toEqual({
        source: ['aws.cloudwatch'],
        'detail-type': ['CloudWatch Alarm State Change'],
        account: [OTHER_ALARM_ENTRY.account],
        detail: { alarmName: [OTHER_ALARM_ENTRY.alarmName], state: { value: ['ALARM'] } },
      });
    });

    test('creates one rule per entry, each starting contain with SkipIfContained', () => {
      const rules = alarmRules(template);
      expect(Object.keys(rules).sort((a, b) => a.localeCompare(b))).toEqual([OTHER_ALARM_ENTRY.alarmName, DNS_ALARM]);
      expect(Object.keys(autoContainRules(template))).toHaveLength(3);
      for (const ruleProps of Object.values(rules)) {
        const [contain] = ruleProps.Targets as RuleTarget[];
        expect(JSON.stringify(contain.Arn)).toContain('automation-definition');
        expect(contain.RoleArn).toEqual({ 'Fn::GetAtt': [targetRoleId, 'Arn'] });
        expect(containInput(ruleProps)).toEqual({ SkipIfContained: ['true'] });
        expect(ruleProps.State).toBe('ENABLED');
      }
    });

    test('names each rule by a hash of its account and alarm name, never the alarm name itself', () => {
      const ssmNames = Object.values(template.findResources(SSM_PARAMETER)).map(p => String(p.Properties.Name));
      const alarmRuleParams = ssmNames.filter(name => /eventbridge-rule\/autocontain-alarm-/.test(name));
      expect(alarmRuleParams).toHaveLength(4);
      for (const name of alarmRuleParams) {
        expect(name).toMatch(/eventbridge-rule\/autocontain-alarm-[0-9a-f]{8}-auto-runtime\/(name|arn)$/);
        expect(name).not.toContain(DNS_ALARM);
      }
    });

    test('keeps every resource when the entries are reordered', () => {
      const reordered = synth({ containment: { autoContain: { alarms: [OTHER_ALARM_ENTRY, DNS_ALARM_ENTRY] } } });
      expect(Object.keys(reordered.template.toJSON().Resources).sort((a, b) => a.localeCompare(b))).toEqual(
        Object.keys(template.toJSON().Resources).sort((a, b) => a.localeCompare(b)),
      );
      expect(alarmRules(reordered.template)[DNS_ALARM].Name).toEqual(alarmRules(template)[DNS_ALARM].Name);
    });

    test('an alarm of the same name in another account gets its own rule', () => {
      const { template: twoAccounts } = synth({
        containment: { autoContain: { alarms: [DNS_ALARM_ENTRY, { account: '111111111111', alarmName: DNS_ALARM }] } },
      });
      const accounts = Object.values(autoContainRules(twoAccounts))
        .map(props => (props.EventPattern as { account?: string[] }).account)
        .filter(account => account !== undefined);
      expect(accounts).toEqual(expect.arrayContaining([[NETWORK_ACCOUNT], ['111111111111']]));
    });
  });

  describe('Runtime with approvers and every signal, with a created alarms topic', () => {
    let template: Template;

    beforeAll(() => {
      ({ template } = synth({
        alarms: { throttleCountThreshold: 100, createNotificationTopic: true },
        containment: {
          autoContain: {
            approvers: [APPROVER, SECOND_APPROVER],
            minRequiredApprovals: 2,
            guardDuty: {},
            alarms: [DNS_ALARM_ENTRY],
          },
        },
      }));
    });

    test("passes the shared approvals in every rule's contain Input", () => {
      const rules = Object.values(autoContainRules(template));
      expect(rules).toHaveLength(3);
      for (const ruleProps of rules) {
        expect(containInput(ruleProps)).toEqual({
          SkipIfContained: ['true'],
          Approvers: [APPROVER, SECOND_APPROVER],
          MinRequiredApprovals: ['2'],
        });
      }
    });

    test('notifies the topic from every rule through its own delivery role, each with its own message', () => {
      const topicId = logicalId(template, 'AWS::SNS::Topic', '');
      const notify = Object.values(autoContainRules(template)).map(props => (props.Targets as RuleTarget[])[1]);
      expect(notify.map(target => target.Arn)).toEqual([{ Ref: topicId }, { Ref: topicId }, { Ref: topicId }]);
      expect(new Set(notify.map(target => JSON.stringify(target.RoleArn))).size).toBe(3);
      const guardDutyMessage = JSON.stringify((ruleWithSource(template, GUARDDUTY_SOURCE).Targets as RuleTarget[])[1]);
      expect(guardDutyMessage).toContain('GuardDuty reported a finding');
      expect(guardDutyMessage).toContain('$.detail.type');
      expect(guardDutyMessage).toContain('waits for 2 approval(s)');
      expect(guardDutyMessage).not.toContain('$.detail.errorCode');
      const alarmMessage = JSON.stringify((alarmRules(template)[DNS_ALARM].Targets as RuleTarget[])[1]);
      expect(alarmMessage).toContain('an alarm entered ALARM');
      expect(alarmMessage).toContain('$.detail.state.reason');
      expect(alarmMessage).not.toContain('$.detail.errorCode');
    });

    test('gives every rule its own FailedInvocations alarm on the topic, with names that do not collide', () => {
      const topicId = logicalId(template, 'AWS::SNS::Topic', '');
      const failed = Object.values(template.findResources('AWS::CloudWatch::Alarm'))
        .map(resource => (resource as Resource).Properties)
        .filter(props => props.MetricName === 'FailedInvocations');
      expect(failed).toHaveLength(3);
      const ruleRefs = Object.keys(autoContainRules(template)).map(id => ({ Ref: id }));
      expect(failed.map(props => (props.Dimensions as { Value: unknown }[])[0].Value)).toEqual(
        expect.arrayContaining(ruleRefs),
      );
      expect(new Set(failed.map(props => props.AlarmName)).size).toBe(3);
      for (const props of failed) {
        expect(props.AlarmActions).toEqual([{ Ref: topicId }]);
      }
    });

    test('gives the delivery roles distinct names', () => {
      const roleNames = Object.entries(template.findResources('AWS::IAM::Role'))
        .filter(([id]) => id.includes('NotificationRole'))
        .map(([, resource]) => (resource as Resource).Properties.RoleName);
      expect(roleNames).toHaveLength(3);
      expect(new Set(roleNames).size).toBe(3);
    });

    test.each([
      ['GuardDuty', 'GuardDuty'],
      ['alarm', 'Alarm[0-9a-f]{8}'],
    ])(
      "trusts the %s rule's delivery role only for that rule, and lets it publish to the topic and use its key",
      (_signal, constructPrefix) => {
        const topicId = logicalId(template, 'AWS::SNS::Topic', '');
        const findId = (type: string, pattern: string): string => {
          const id = Object.keys(template.findResources(type)).find(key => new RegExp(pattern).test(key));
          if (!id) {
            throw new Error(`No ${type} matching ${pattern}`);
          }
          return id;
        };
        const ruleId = findId('AWS::Events::Rule', `^runtimeAutoContainment${constructPrefix}Rule[0-9A-F]{8}$`);
        const roleId = findId(
          'AWS::IAM::Role',
          `^runtimeAutoContainment${constructPrefix}RuleNotificationRole[0-9A-F]{8}$`,
        );
        const ruleName = autoContainRules(template)[ruleId].Name as string;
        const trust = properties(template, 'AWS::IAM::Role', roleId).AssumeRolePolicyDocument as {
          Statement: { Condition: unknown; Principal: unknown }[];
        };
        expect(trust.Statement).toHaveLength(1);
        expect(trust.Statement[0].Principal).toEqual({ Service: 'events.amazonaws.com' });
        expect(trust.Statement[0].Condition).toEqual({
          StringEquals: {
            'aws:SourceAccount': 'test-account',
            'aws:SourceArn': `arn:test-partition:events:test-region:test-account:rule/${ruleName}`,
          },
        });
        template.hasResourceProperties('AWS::IAM::Policy', {
          Roles: [{ Ref: roleId }],
          PolicyDocument: {
            Statement: Match.arrayWith([
              Match.objectLike({ Action: 'sns:Publish', Resource: { Ref: topicId } }),
              Match.objectLike({ Action: ['kms:Decrypt', 'kms:GenerateDataKey*'] }),
            ]),
          },
        });
        const [, notify] = autoContainRules(template)[ruleId].Targets as RuleTarget[];
        expect(notify.RoleArn).toEqual({ 'Fn::GetAtt': [roleId, 'Arn'] });
      },
    );
  });

  describe('Runtime with the GuardDuty and alarm signals and an existing alarms topic', () => {
    test('notifies the existing topic from each new rule and alarms on each one to it', () => {
      const { template, stack } = synth({
        alarms: { throttleCountThreshold: 100, notificationTopicArn: EXISTING_TOPIC_ARN },
        containment: { autoContain: { deniedCalls: false, guardDuty: {}, alarms: [DNS_ALARM_ENTRY] } },
      });
      const rules = Object.values(autoContainRules(template));
      expect(rules).toHaveLength(2);
      for (const ruleProps of rules) {
        expect((ruleProps.Targets as RuleTarget[])[1].Arn).toBe(EXISTING_TOPIC_ARN);
      }
      const failed = Object.values(template.findResources('AWS::CloudWatch::Alarm'))
        .map(resource => (resource as Resource).Properties)
        .filter(props => props.MetricName === 'FailedInvocations');
      expect(failed.map(props => props.AlarmActions)).toEqual([[EXISTING_TOPIC_ARN], [EXISTING_TOPIC_ARN]]);
      expect(warnings(stack, `notifies the existing SNS topic ${EXISTING_TOPIC_ARN}`)).toHaveLength(1);
    });
  });

  describe('Runtime with the GuardDuty and alarm signals and createParams: false', () => {
    test('publishes no SSM parameters for the new rules', () => {
      const { template } = synth({
        createParams: false,
        containment: { autoContain: { guardDuty: {}, alarms: [DNS_ALARM_ENTRY] } },
      });
      const names = Object.values(template.findResources(SSM_PARAMETER)).map(p => String(p.Properties.Name));
      expect(names.filter(n => n.includes('autocontain'))).toEqual([]);
      expect(Object.keys(autoContainRules(template))).toHaveLength(3);
    });
  });

  describe('Runtime with the most alarms allowed and every other signal', () => {
    test("keeps the shared target role's trust policy within IAM's 2048-character limit at the longest names", () => {
      const alarms = Array.from({ length: MAX_AUTO_CONTAIN_ALARMS }, (_, i) => ({
        account: NETWORK_ACCOUNT,
        alarmName: `alarm-${i}`,
      }));
      const { template } = synth({ containment: { autoContain: { guardDuty: {}, alarms } } });
      const trust = properties(template, 'AWS::IAM::Role', TARGET_ROLE).AssumeRolePolicyDocument as {
        Statement: { Condition: { StringEquals: { 'aws:SourceArn': string[] } } }[];
      };
      const sourceArns = trust.Statement[0].Condition.StringEquals['aws:SourceArn'];
      expect(sourceArns).toHaveLength(MAX_AUTO_CONTAIN_ALARMS + 2);
      // The longest partition and Region, a real account ID, and rule names at their 64-character cap.
      const longestArn = `arn:aws-us-gov:events:ap-southeast-4:123456789012:rule/${'x'.repeat(64)}`;
      const worstCase = JSON.stringify({
        ...trust,
        Statement: [
          {
            ...trust.Statement[0],
            Condition: {
              StringEquals: { 'aws:SourceAccount': '123456789012', 'aws:SourceArn': sourceArns.map(() => longestArn) },
            },
          },
        ],
      });
      expect(worstCase.length).toBeLessThan(1900);
    });
  });

  describe('Runtime with deniedCalls: false and guardDuty', () => {
    let template: Template;
    let stack: Stack;

    beforeAll(() => {
      ({ template, stack } = synth({
        // A grant the denied-calls check would reject on the default list.
        policies: [{ policyDocument: { Statement: [{ Effect: 'Allow', Action: 'ec2:*', Resource: '*' }] } }],
        containment: { autoContain: { deniedCalls: false, guardDuty: {} } },
      }));
    });

    test('creates the GuardDuty rule and no CloudTrail denied-call rule', () => {
      const rules = Object.values(autoContainRules(template));
      expect(rules).toHaveLength(1);
      expect((rules[0].EventPattern as { source: unknown }).source).toEqual([GUARDDUTY_SOURCE]);
      expect(JSON.stringify(rules)).not.toContain('AWS API Call via CloudTrail');
      expect(JSON.stringify(rules)).not.toContain('ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS');
    });

    test('trusts EventBridge for the GuardDuty rule alone', () => {
      const trust = properties(template, 'AWS::IAM::Role', TARGET_ROLE).AssumeRolePolicyDocument as {
        Statement: { Condition: { StringEquals: Record<string, unknown> } }[];
      };
      expect(trust.Statement[0].Condition.StringEquals['aws:SourceArn']).toBe(
        `arn:test-partition:events:test-region:test-account:rule/${ruleWithSource(template, GUARDDUTY_SOURCE).Name}`,
      );
    });

    test('publishes no denied-calls rule parameters', () => {
      const names = Object.values(template.findResources(SSM_PARAMETER)).map(p => String(p.Properties.Name));
      expect(names.filter(name => /eventbridge-rule\/autocontain-auto-runtime\//.test(name))).toEqual([]);
    });

    test('raises no denied-calls warning', () => {
      expect(warnings(stack, 'eventSources lists')).toHaveLength(0);
    });
  });

  describe('Runtime with deniedCalls: false and alarms on a referenced roleArn', () => {
    test("creates only the alarm rule, and no denied-call warning about the role's other users", () => {
      const { template, stack } = synth({
        roleArn: EXISTING_ROLE_ARN,
        containment: { autoContain: { deniedCalls: false, alarms: [DNS_ALARM_ENTRY] } },
      });
      expect(Object.keys(autoContainRules(template))).toHaveLength(1);
      expect(Object.keys(alarmRules(template))).toEqual([DNS_ALARM]);
      expect(warnings(stack, 'matches denied calls by the referenced execution role')).toHaveLength(0);
      expect(warnings(stack, 'Containment targets the referenced execution role')).toHaveLength(1);
    });
  });

  describe('Runtime with an existing autoContain block and none of the new fields', () => {
    test('deniedCalls: true changes nothing', () => {
      const before = synth({ containment: { autoContain: { approvers: [APPROVER] } } }).template.toJSON();
      const explicit = synth({ containment: { autoContain: { approvers: [APPROVER], deniedCalls: true } } });
      expect(explicit.template.toJSON()).toEqual(before);
    });

    test('creates the same auto-contain resources, under the same logical IDs, as before the other signals', () => {
      const { template } = synth({
        alarms: { throttleCountThreshold: 100, createNotificationTopic: true },
        containment: { autoContain: {} },
      });
      const autoContainIds = Object.keys(template.toJSON().Resources)
        .filter(id => id.includes('AutoContainment'))
        .sort((a, b) => a.localeCompare(b));
      expect(autoContainIds).toEqual(EXISTING_AUTO_CONTAIN_LOGICAL_IDS);
      const description = properties(template, 'AWS::IAM::Role', TARGET_ROLE).Description;
      expect(description).toBe(
        'Lets the auto-contain rule of Bedrock AgentCore Runtime auto-runtime start its contain runbook',
      );
      expect(JSON.stringify(targets(template)[1].InputTransformer)).toContain(
        'runtime auto-runtime was denied a listed call',
      );
    });
  });

  describe('Synth failures', () => {
    test('autoContain with containment.enabled: false names both properties', () => {
      expect(() => synth({ containment: { enabled: false, autoContain: {} } })).toThrow(
        /containment\.autoContain.*containment\.enabled: false/,
      );
    });

    test('a us-east-1-only source outside us-east-1 names the source and the Region', () => {
      expect(() =>
        synth({ containment: { autoContain: { eventSources: ['ec2.amazonaws.com', 'iam.amazonaws.com'] } } }),
      ).toThrow(/iam\.amazonaws\.com, which CloudTrail records only in us-east-1.*deploys in test-region/);
    });

    test('a source whose service the policies allow names the action and the source', () => {
      expect(() =>
        synth({
          policies: [
            { policyDocument: { Statement: [{ Effect: 'Allow', Action: ['ec2:DescribeInstances'], Resource: '*' }] } },
          ],
          containment: { autoContain: {} },
        }),
      ).toThrow(/matches ec2\.amazonaws\.com, but the execution role is granted ec2:DescribeInstances/);
    });

    test.each([
      ['bedrock.amazonaws.com', 'bedrock:InvokeModel'],
      ['logs.amazonaws.com', 'logs:DescribeLogStreams'],
      ['monitoring.amazonaws.com', 'cloudwatch:PutMetricData'],
      ['bedrock-agentcore.amazonaws.com', 'bedrock-agentcore:GetWorkloadAccessToken'],
    ])("a source the module's own policy grants (%s) names the granted action", (source, action) => {
      expect(() => synth({ containment: { autoContain: { eventSources: [source] } } })).toThrow(
        new RegExp(`matches ${source.replace(/\./g, '\\.')}, but the execution role is granted ${action}`),
      );
    });

    test('a Deny statement or a policyArn on a listed service does not fail', () => {
      expect(() =>
        synth({
          policies: [
            { policyDocument: { Statement: [{ Effect: 'Deny', Action: 'ec2:RunInstances', Resource: '*' }] } },
            { policyArn: 'arn:aws:iam::123456789012:policy/ec2-read' },
          ],
          containment: { autoContain: {} },
        }),
      ).not.toThrow();
    });

    test('an empty approvers list fails', () => {
      expect(() => synth({ containment: { autoContain: { approvers: [] } } })).toThrow(
        /approvers must list 1 to 10 principals.*received 0/,
      );
    });

    test.each([
      [undefined, 1],
      [[APPROVER], 2],
      [[APPROVER], 0],
      [[APPROVER], 1.5],
    ])('minRequiredApprovals with approvers %p and %p fails naming both', (approvers, minRequiredApprovals) => {
      expect(() => synth({ containment: { autoContain: { approvers, minRequiredApprovals } } })).toThrow(
        /minRequiredApprovals is .*, but containment\.autoContain\.approvers names/,
      );
    });

    test('more approvers than aws:approve accepts fails', () => {
      const approvers = Array.from({ length: 11 }, (_, i) => `arn:aws:iam::123456789012:role/approver-${i}`);
      expect(() => synth({ containment: { autoContain: { approvers } } })).toThrow(
        /approvers must list 1 to 10 principals.*received 11/,
      );
    });

    test.each([[['']], [['  ']], [[APPROVER, '']]])(
      'approvers %p with a blank entry fails, since the runbook would drop it',
      approvers => {
        expect(() => synth({ containment: { autoContain: { approvers } } })).toThrow(
          /approvers has 1 blank entry.*would contain without approval/,
        );
      },
    );

    test('a repeated approver fails, since it could never make up a second approval', () => {
      expect(() =>
        synth({ containment: { autoContain: { approvers: [APPROVER, ` ${APPROVER} `], minRequiredApprovals: 2 } } }),
      ).toThrow(`approvers lists ${APPROVER} more than once`);
    });

    test('an empty eventSources list fails', () => {
      expect(() => synth({ containment: { autoContain: { eventSources: [] } } })).toThrow(
        /must list at least one event source/,
      );
    });

    test('deniedCalls: false with neither guardDuty nor alarms fails naming all three', () => {
      expect(() => synth({ containment: { autoContain: { deniedCalls: false } } })).toThrow(
        /autoContain\.deniedCalls is false and neither containment\.autoContain\.guardDuty nor containment\.autoContain\.alarms is set/,
      );
    });

    test('eventSources with deniedCalls: false fails, since nothing would read it', () => {
      expect(() =>
        synth({
          containment: { autoContain: { deniedCalls: false, eventSources: ['ec2.amazonaws.com'], guardDuty: {} } },
        }),
      ).toThrow(/eventSources applies only to the denied-calls signal.*deniedCalls: false/);
    });

    test('guardDuty on a referenced roleArn fails, pointing to the README example', () => {
      expect(() => synth({ roleArn: EXISTING_ROLE_ARN, containment: { autoContain: { guardDuty: {} } } })).toThrow(
        /containment\.autoContain\.guardDuty .*roleArn.*"Example EventBridge trigger"/,
      );
    });

    test.each([
      ['guardDuty', { guardDuty: {} }],
      ['alarms', { alarms: [DNS_ALARM_ENTRY] }],
    ])('%s with containment.enabled: false names both properties', (_signal, signal) => {
      expect(() => synth({ containment: { enabled: false, autoContain: { deniedCalls: false, ...signal } } })).toThrow(
        /containment\.autoContain.*containment\.enabled: false/,
      );
    });

    test.each([['11112222333'], ['1111222233334'], ['11112222333a'], [' 111122223333']])(
      'an alarms account of %p fails naming the entry',
      account => {
        expect(() => synth({ containment: { autoContain: { alarms: [{ account, alarmName: DNS_ALARM }] } } })).toThrow(
          /containment\.autoContain\.alarms\[0\]\.account must be a 12-digit AWS account ID/,
        );
      },
    );

    test('an alarms account YAML read as a number fails', () => {
      const alarms = [{ account: 111122223333 as unknown as string, alarmName: DNS_ALARM }];
      expect(() => synth({ containment: { autoContain: { alarms } } })).toThrow(/alarms\[0\]\.account must be/);
    });

    test.each([[''], ['  ']])('an alarmName of %p fails naming the entry', alarmName => {
      expect(() =>
        synth({ containment: { autoContain: { alarms: [DNS_ALARM_ENTRY, { account: NETWORK_ACCOUNT, alarmName }] } } }),
      ).toThrow(/containment\.autoContain\.alarms\[1\]\.alarmName must name the alarm/);
    });

    test(`more than ${MAX_AUTO_CONTAIN_ALARMS} alarms fails, since the target role's trust policy would be too long`, () => {
      const alarms = Array.from({ length: MAX_AUTO_CONTAIN_ALARMS + 1 }, (_, i) => ({
        account: NETWORK_ACCOUNT,
        alarmName: `alarm-${i}`,
      }));
      expect(() => synth({ containment: { autoContain: { alarms } } })).toThrow(
        /alarms lists 11 alarms; at most 10 are allowed/,
      );
    });

    test('an alarmName YAML read as a number fails, printing the value', () => {
      const alarms = [{ account: NETWORK_ACCOUNT, alarmName: 404 as unknown as string }];
      expect(() => synth({ containment: { autoContain: { alarms } } })).toThrow(
        'containment.autoContain.alarms[0].alarmName must name the alarm; received 404.',
      );
    });

    test('a repeated alarms entry fails', () => {
      expect(() =>
        synth({ containment: { autoContain: { alarms: [DNS_ALARM_ENTRY, { ...DNS_ALARM_ENTRY }] } } }),
      ).toThrow(`containment.autoContain.alarms lists alarm ${DNS_ALARM} in account ${NETWORK_ACCOUNT} more than once`);
    });

    test('an empty alarms list fails', () => {
      expect(() => synth({ containment: { autoContain: { deniedCalls: false, alarms: [] } } })).toThrow(
        /alarms must list at least one alarm/,
      );
    });

    test.each([[0], [0.5], [10.5], [Number.NaN]])('guardDuty.minSeverity %p fails', minSeverity => {
      expect(() => synth({ containment: { autoContain: { guardDuty: { minSeverity } } } })).toThrow(
        /guardDuty\.minSeverity must be a number from 1 to 10/,
      );
    });
  });

  describe('Region handling', () => {
    test('allows us-east-1-only sources in us-east-1', () => {
      expect(() =>
        synthIn(testApp => new Stack(testApp, 'use1', { env: { account: 'test-account', region: 'us-east-1' } }), {
          containment: { autoContain: { eventSources: ['iam.amazonaws.com'] } },
        }),
      ).not.toThrow();
    });

    test('warns instead of failing when the Region is unresolved at synth', () => {
      const { stack } = synthIn(testApp => new Stack(testApp, 'agnostic'), {
        containment: { autoContain: { eventSources: ['organizations.amazonaws.com', 'ec2.amazonaws.com'] } },
      });
      expect(
        warnings(stack, 'lists organizations.amazonaws.com, which CloudTrail records only in us-east-1'),
      ).toHaveLength(1);
    });
  });

  describe('resolveAutoContainEventSources', () => {
    test('returns a copy of the default when none is configured', () => {
      const resolved = resolveAutoContainEventSources(undefined);
      expect(resolved).toEqual(DEFAULT_AUTO_CONTAIN_EVENT_SOURCES);
      expect(resolved).not.toBe(DEFAULT_AUTO_CONTAIN_EVENT_SOURCES);
    });

    test('returns a configured list unchanged', () => {
      expect(resolveAutoContainEventSources(['s3.amazonaws.com'])).toEqual(['s3.amazonaws.com']);
    });

    test.each([['ec2'], ['EC2.amazonaws.com'], ['ec2.amazonaws.com.evil'], ['aws.ec2']])('rejects %p', source => {
      expect(() => resolveAutoContainEventSources([source])).toThrow(/must be CloudTrail event sources/);
    });
  });

  describe('validateAutoContainRegion', () => {
    test('returns nothing when no us-east-1-only source is listed', () => {
      expect(validateAutoContainRegion(['ec2.amazonaws.com'], 'eu-west-1')).toEqual([]);
    });

    test('returns nothing in us-east-1', () => {
      expect(validateAutoContainRegion(['cloudfront.amazonaws.com'], 'us-east-1')).toEqual([]);
    });

    test('returns the us-east-1-only sources for an unresolved Region', () => {
      expect(validateAutoContainRegion(['iam.amazonaws.com', 'ec2.amazonaws.com'], Aws.REGION)).toEqual([
        'iam.amazonaws.com',
      ]);
    });

    test('fails in another resolved Region', () => {
      expect(() => validateAutoContainRegion(['cloudfront.amazonaws.com'], 'eu-west-1')).toThrow(
        /deploys in eu-west-1/,
      );
    });
  });

  describe('validateAutoContainApprovers', () => {
    test.each([
      [undefined],
      [[APPROVER]],
      [Array.from({ length: MAX_AUTO_CONTAIN_APPROVERS }, (_, i) => `${APPROVER}-${i}`)],
    ])('accepts %p', approvers => {
      expect(() => validateAutoContainApprovers(approvers)).not.toThrow();
    });

    test.each([[[]], [Array.from({ length: MAX_AUTO_CONTAIN_APPROVERS + 1 }, (_, i) => `${APPROVER}-${i}`)]])(
      'rejects %p',
      approvers => {
        expect(() => validateAutoContainApprovers(approvers)).toThrow(/must list 1 to 10 principals/);
      },
    );

    test.each([
      [[''], /1 blank entry/],
      [['  ', APPROVER, ''], /2 blank entry/],
      [[APPROVER, APPROVER], /more than once/],
      [[APPROVER, ` ${APPROVER}`], /more than once/],
    ])('rejects %p', (approvers, message) => {
      expect(() => validateAutoContainApprovers(approvers)).toThrow(message);
    });
  });

  describe('validateAutoContainMinApprovals', () => {
    test.each([
      [undefined, undefined],
      [[APPROVER], undefined],
      [[APPROVER], 1],
      [[APPROVER, SECOND_APPROVER], 2],
    ])('accepts approvers %p with %p', (approvers, minRequiredApprovals) => {
      expect(() => validateAutoContainMinApprovals(approvers, minRequiredApprovals)).not.toThrow();
    });

    test.each([
      [[APPROVER, APPROVER], 2],
      [[APPROVER, ''], 2],
    ])('counts only different named principals in %p, so %p fails', (approvers, minRequiredApprovals) => {
      expect(() => validateAutoContainMinApprovals(approvers, minRequiredApprovals)).toThrow(
        /names 1 different principal/,
      );
    });
  });

  describe('validateAutoContainPolicyOverlap', () => {
    test.each([['ec2:*'], ['EC2:DescribeInstances'], ['*'], ['*:*'], ['ec?:Describe*'], ['e*:Get*']])(
      'rejects %p against ec2.amazonaws.com',
      action => {
        expect(() => validateAutoContainPolicyOverlap(['ec2.amazonaws.com'], [action])).toThrow(
          /matches ec2\.amazonaws\.com/,
        );
      },
    );

    test('matches a wildcard prefix against every listed source, naming the first it covers', () => {
      expect(() => validateAutoContainPolicyOverlap(DEFAULT_AUTO_CONTAIN_EVENT_SOURCES, ['cloud*:Describe*'])).toThrow(
        /matches cloudtrail\.amazonaws\.com, but the execution role is granted cloud\*:Describe\*/,
      );
    });

    test('maps monitoring.amazonaws.com to the cloudwatch prefix of the actions it records', () => {
      expect(() =>
        validateAutoContainPolicyOverlap(['monitoring.amazonaws.com'], ['cloudwatch:PutMetricData']),
      ).toThrow(/matches monitoring\.amazonaws\.com/);
      expect(() => validateAutoContainPolicyOverlap(['monitoring.amazonaws.com'], ['monitoring:Get'])).not.toThrow();
    });

    test('allows actions on services that are not listed', () => {
      expect(() =>
        validateAutoContainPolicyOverlap(DEFAULT_AUTO_CONTAIN_EVENT_SOURCES, [
          's3:GetObject',
          'ec2messages:GetMessages',
          's3*:Get*',
          'ec2.:Describe*',
        ]),
      ).not.toThrow();
    });
  });
  describe('validateAutoContainSignals', () => {
    test.each([
      [{}],
      [{ deniedCalls: false, guardDuty: {} }],
      [{ deniedCalls: false, alarms: [DNS_ALARM_ENTRY] }],
      [{ deniedCalls: true, eventSources: ['ec2.amazonaws.com'] }],
    ])('accepts %p on a created role', autoContain => {
      expect(() => validateAutoContainSignals(autoContain, { referencedExecutionRole: false })).not.toThrow();
    });

    test('accepts alarms on a referenced role', () => {
      expect(() =>
        validateAutoContainSignals({ alarms: [DNS_ALARM_ENTRY] }, { referencedExecutionRole: true }),
      ).not.toThrow();
    });

    test('rejects guardDuty on a referenced role', () => {
      expect(() => validateAutoContainSignals({ guardDuty: {} }, { referencedExecutionRole: true })).toThrow(
        /not known at synth for a roleArn role/,
      );
    });

    test('rejects deniedCalls: false alone', () => {
      expect(() => validateAutoContainSignals({ deniedCalls: false }, { referencedExecutionRole: false })).toThrow(
        /would start contain on nothing/,
      );
    });
  });

  describe('resolveAutoContainGuardDutyMinSeverity', () => {
    test.each([
      [undefined, 7],
      [1, 1],
      [4, 4],
      [8.5, 8.5],
      [10, 10],
    ])('resolves %p to %p', (minSeverity, expected) => {
      expect(resolveAutoContainGuardDutyMinSeverity(minSeverity)).toBe(expected);
    });

    test.each([[0.99], [10.01], [-1], [Number.POSITIVE_INFINITY], ['7' as unknown as number]])(
      'rejects %p',
      minSeverity => {
        expect(() => resolveAutoContainGuardDutyMinSeverity(minSeverity)).toThrow(/from 1 to 10/);
      },
    );
  });

  describe('validateAutoContainAlarms', () => {
    test.each([[undefined], [[DNS_ALARM_ENTRY]], [[DNS_ALARM_ENTRY, OTHER_ALARM_ENTRY]]])('accepts %p', alarms => {
      expect(() => validateAutoContainAlarms(alarms)).not.toThrow();
    });

    test('accepts one alarm name in two accounts', () => {
      expect(() =>
        validateAutoContainAlarms([DNS_ALARM_ENTRY, { account: OTHER_ALARM_ENTRY.account, alarmName: DNS_ALARM }]),
      ).not.toThrow();
    });

    test.each([
      [[], /at least one alarm/],
      [[{ account: '1234', alarmName: DNS_ALARM }], /alarms\[0\]\.account/],
      [[{ account: NETWORK_ACCOUNT, alarmName: '' }], /alarms\[0\]\.alarmName/],
      [[OTHER_ALARM_ENTRY, DNS_ALARM_ENTRY, DNS_ALARM_ENTRY], /more than once/],
    ])('rejects %p', (alarms, message) => {
      expect(() => validateAutoContainAlarms(alarms)).toThrow(message);
    });
  });
  describe('RuntimeAutoContainment', () => {
    test('refuses to be created without a signal', () => {
      const testApp = new MdaaTestApp();
      const runtime = new BedrockAgentcoreRuntimeL3Construct(testApp.testStack, 'runtime', {
        agentRuntimeName: 'auto-runtime',
        agentRuntimeArtifact: {
          containerConfiguration: { containerUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/my-runtime:latest' },
        },
        networkConfiguration: { securityGroups: ['sg-12345678'], subnets: ['subnet-12345678'] },
        naming: testApp.naming,
        roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
      });
      const containment = runtime.containment;
      if (!containment) {
        throw new Error('Expected the default containment runbooks');
      }
      expect(
        () =>
          new RuntimeAutoContainment(testApp.testStack, 'no-signal', {
            naming: testApp.naming,
            runtimeName: 'auto-runtime',
            containment,
          }),
      ).toThrow('Internal error: RuntimeAutoContainment needs at least one signal.');
    });
  });
});
