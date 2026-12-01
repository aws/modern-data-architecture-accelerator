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
  resolveAutoContainEventSources,
  MAX_AUTO_CONTAIN_APPROVERS,
  validateAutoContainApprovers,
  validateAutoContainMinApprovals,
  validateAutoContainPolicyOverlap,
  validateAutoContainRegion,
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
      targetRoleId = logicalId(template, 'AWS::IAM::Role', 'AutoContainmentTargetRole');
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
      expect(properties(template, 'AWS::IAM::Role', 'AutoContainmentTargetRole').AssumeRolePolicyDocument).toEqual({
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
      const role = properties(template, 'AWS::IAM::Role', 'AutoContainmentTargetRole');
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
      const names = Object.values(template.findResources('AWS::SSM::Parameter')).map(p => String(p.Properties.Name));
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
      const names = Object.values(template.findResources('AWS::SSM::Parameter')).map(p => String(p.Properties.Name));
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
});
