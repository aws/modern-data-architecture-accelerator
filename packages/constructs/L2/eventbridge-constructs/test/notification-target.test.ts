/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { EventBus, RuleTargetInput } from 'aws-cdk-lib/aws-events';
import { Key } from 'aws-cdk-lib/aws-kms';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { addSnsNotificationTarget, MdaaRule } from '../lib';

type Suppression = { id: string; applies_to?: string[] };
type Resource = { Properties: Record<string, unknown>; Metadata?: { cdk_nag?: { rules_to_suppress: Suppression[] } } };

describe('addSnsNotificationTarget', () => {
  let template: Template;
  let topicId: string;
  let keyId: string;
  let roleId: string;
  let ruleName: string;

  beforeAll(() => {
    const testApp = new MdaaTestApp();
    const topic = new Topic(testApp.testStack, 'TestTopic', { masterKey: new Key(testApp.testStack, 'TestKey') });
    const rule = new MdaaRule(testApp.testStack, 'TestRule', {
      naming: testApp.naming,
      ruleName: 'notify',
      eventPattern: { source: ['aws.test-service'] },
    });
    addSnsNotificationTarget(rule, {
      naming: testApp.naming,
      topic,
      message: RuleTargetInput.fromText('alert'),
      roleName: 'notify-delivery',
    });
    template = Template.fromStack(testApp.testStack);
    topicId = Object.keys(template.findResources('AWS::SNS::Topic'))[0];
    keyId = Object.keys(template.findResources('AWS::KMS::Key'))[0];
    roleId = Object.keys(template.findResources('AWS::IAM::Role'))[0];
    ruleName = Object.values(template.findResources('AWS::Events::Rule'))[0].Properties.Name;
  });

  test('targets the topic through the delivery role with the given message', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      Targets: [{ Arn: { Ref: topicId }, Input: '"alert"', RoleArn: { 'Fn::GetAtt': [roleId, 'Arn'] } }],
    });
  });

  test('trusts EventBridge only on behalf of this rule in this account, and says what the role is for', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      RoleName: Match.stringLikeRegexp('notify-delivery'),
      Description: 'Publishes the matches of one EventBridge rule to its notification topic',
      AssumeRolePolicyDocument: {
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
      },
    });
  });

  test('grants publish on the topic and use of its key to the role, and nothing to the topic policy', () => {
    template.resourceCountIs('AWS::SNS::TopicPolicy', 0);
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: roleId }],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'sns:Publish', Effect: 'Allow', Resource: { Ref: topicId } }),
          Match.objectLike({
            Action: ['kms:Decrypt', 'kms:GenerateDataKey*'],
            Resource: { 'Fn::GetAtt': [keyId, 'Arn'] },
          }),
        ]),
      },
    });
  });

  test("suppresses only the delivery role's inline-policy findings and the KMS action family", () => {
    const role = template.findResources('AWS::IAM::Role')[roleId] as Resource;
    const suppressions = role.Metadata?.cdk_nag?.rules_to_suppress ?? [];
    expect(suppressions.map(s => s.id)).toEqual([
      'NIST.800.53.R5-IAMNoInlinePolicy',
      'HIPAA.Security-IAMNoInlinePolicy',
      'PCI.DSS.321-IAMNoInlinePolicy',
      'AwsSolutions-IAM5',
    ]);
    expect(suppressions.find(s => s.id === 'AwsSolutions-IAM5')?.applies_to).toEqual(['Action::kms:GenerateDataKey*']);
    const rule = Object.values(template.findResources('AWS::Events::Rule'))[0] as Resource;
    expect(rule.Metadata?.cdk_nag).toBeUndefined();
  });

  test('grants publish on an imported topic to the role, since CDK cannot change its topic policy', () => {
    const testApp = new MdaaTestApp();
    const topicArn = 'arn:test-partition:sns:test-region:test-account:existing-alarms';
    const rule = new MdaaRule(testApp.testStack, 'ImportedTopicRule', {
      naming: testApp.naming,
      ruleName: 'on-imported',
      eventPattern: { source: ['aws.test-service'] },
    });
    addSnsNotificationTarget(rule, {
      naming: testApp.naming,
      topic: Topic.fromTopicArn(testApp.testStack, 'ImportedTopic', topicArn),
      message: RuleTargetInput.fromText('alert'),
      roleName: 'imported-delivery',
    });
    const importedTemplate = Template.fromStack(testApp.testStack);
    const importedRoleId = Object.keys(importedTemplate.findResources('AWS::IAM::Role'))[0];
    importedTemplate.resourceCountIs('AWS::SNS::TopicPolicy', 0);
    importedTemplate.hasResourceProperties('AWS::Events::Rule', {
      Targets: [{ Arn: topicArn, RoleArn: { 'Fn::GetAtt': [importedRoleId, 'Arn'] } }],
    });
    importedTemplate.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: importedRoleId }],
      PolicyDocument: {
        Statement: Match.arrayWith([Match.objectLike({ Action: 'sns:Publish', Effect: 'Allow', Resource: topicArn })]),
      },
    });
  });

  test('leaves the bus out of the trusted ARN when the default bus is passed in explicitly', () => {
    const testApp = new MdaaTestApp();
    const rule = new MdaaRule(testApp.testStack, 'DefaultBusRule', {
      naming: testApp.naming,
      ruleName: 'on-default',
      eventBus: EventBus.fromEventBusName(testApp.testStack, 'Default', 'default'),
      eventPattern: { source: ['aws.test-service'] },
    });
    addSnsNotificationTarget(rule, {
      naming: testApp.naming,
      topic: new Topic(testApp.testStack, 'Topic'),
      message: RuleTargetInput.fromText('alert'),
      roleName: 'default-delivery',
    });
    const defaultTemplate = Template.fromStack(testApp.testStack);
    const name = Object.values(defaultTemplate.findResources('AWS::Events::Rule'))[0].Properties.Name;
    const trust = Object.values(defaultTemplate.findResources('AWS::IAM::Role'))[0].Properties.AssumeRolePolicyDocument;
    expect(trust.Statement[0].Condition.StringEquals['aws:SourceArn']).toBe(
      `arn:test-partition:events:test-region:test-account:rule/${name}`,
    );
  });

  test('scopes the trust to a rule on a custom bus imported by name with a literal ARN', () => {
    const testApp = new MdaaTestApp();
    const rule = new MdaaRule(testApp.testStack, 'ImportedBusRule', {
      naming: testApp.naming,
      ruleName: 'on-imported-bus',
      eventBus: EventBus.fromEventBusName(testApp.testStack, 'ImportedBus', 'my-bus'),
      eventPattern: { source: ['aws.test-service'] },
    });
    addSnsNotificationTarget(rule, {
      naming: testApp.naming,
      topic: new Topic(testApp.testStack, 'Topic'),
      message: RuleTargetInput.fromText('alert'),
      roleName: 'imported-bus-delivery',
    });
    const importedBusTemplate = Template.fromStack(testApp.testStack);
    const name = Object.values(importedBusTemplate.findResources('AWS::Events::Rule'))[0].Properties.Name;
    const trust = Object.values(importedBusTemplate.findResources('AWS::IAM::Role'))[0].Properties
      .AssumeRolePolicyDocument;
    expect(trust.Statement[0].Condition.StringEquals['aws:SourceArn']).toBe(
      `arn:test-partition:events:test-region:test-account:rule/my-bus/${name}`,
    );
  });

  test('scopes the trust to a rule on a custom bus by the bus and rule names', () => {
    const testApp = new MdaaTestApp();
    const bus = new EventBus(testApp.testStack, 'Bus', { eventBusName: 'custom-bus' });
    const rule = new MdaaRule(testApp.testStack, 'BusRule', {
      naming: testApp.naming,
      ruleName: 'on-bus',
      eventBus: bus,
      eventPattern: { source: ['aws.test-service'] },
    });
    addSnsNotificationTarget(rule, {
      naming: testApp.naming,
      topic: new Topic(testApp.testStack, 'Topic'),
      message: RuleTargetInput.fromText('alert'),
      roleName: 'bus-delivery',
    });
    const busTemplate = Template.fromStack(testApp.testStack);
    const busId = Object.keys(busTemplate.findResources('AWS::Events::EventBus'))[0];
    const name = Object.values(busTemplate.findResources('AWS::Events::Rule'))[0].Properties.Name;
    const trust = Object.values(busTemplate.findResources('AWS::IAM::Role'))[0].Properties.AssumeRolePolicyDocument;
    expect(trust.Statement[0].Condition.StringEquals['aws:SourceArn']).toEqual({
      'Fn::Join': ['', ['arn:test-partition:events:test-region:test-account:rule/', { Ref: busId }, `/${name}`]],
    });
  });
});
