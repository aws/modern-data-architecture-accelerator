/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { EventBus, RuleTargetInput } from 'aws-cdk-lib/aws-events';
import { Key } from 'aws-cdk-lib/aws-kms';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { addSnsNotificationTarget, MdaaRule } from '../lib';

// The default-bus path is covered by cloudtrail-alert-rules.compliance.test.ts; this adds a rule on a custom bus,
// whose delivery role's trust names the bus as well as the rule.
describe('addSnsNotificationTarget Compliance', () => {
  const testApp = new MdaaTestApp();
  const rule = new MdaaRule(testApp.testStack, 'CustomBusRule', {
    naming: testApp.naming,
    ruleName: 'custom-bus-notify',
    eventBus: new EventBus(testApp.testStack, 'CustomBus', { eventBusName: 'custom-bus' }),
    eventPattern: { source: ['aws.test-service'] },
  });
  addSnsNotificationTarget(rule, {
    naming: testApp.naming,
    // enableKeyRotation satisfies the KMS rotation rules in the AwsSolutions, NIST, and PCI packs.
    topic: new Topic(testApp.testStack, 'CustomBusTopic', {
      masterKey: new Key(testApp.testStack, 'CustomBusKey', { enableKeyRotation: true }),
    }),
    message: RuleTargetInput.fromText('alert'),
    roleName: 'custom-bus-notify-delivery',
  });

  testApp.checkCdkNagCompliance(testApp.testStack);
});
