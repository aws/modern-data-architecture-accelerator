/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { BedrockAgentcoreRuntimeL3Construct, BedrockAgentcoreRuntimeL3ConstructProps } from '../lib';

// The created-topic and existing-topic variants are in bedrock-agentcore-runtime.compliance.test.ts.
function autoContainRuntime(
  testApp: MdaaTestApp,
  overrides: Partial<BedrockAgentcoreRuntimeL3ConstructProps>,
): BedrockAgentcoreRuntimeL3ConstructProps {
  return {
    agentRuntimeName: 'autocontain-nag-runtime',
    agentRuntimeArtifact: {
      containerConfiguration: { containerUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/my-runtime:latest' },
    },
    networkConfiguration: { securityGroups: ['sg-12345678'], subnets: ['subnet-12345678'] },
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
    ...overrides,
  };
}

describe('RuntimeAutoContainment Compliance Tests', () => {
  // No SNS delivery role or alarm: only the rule and its target role.
  describe('Auto-containment without an alarms topic', () => {
    const testApp = new MdaaTestApp();
    new BedrockAgentcoreRuntimeL3Construct(
      testApp.testStack,
      'runtime',
      autoContainRuntime(testApp, { containment: { autoContain: {} } }),
    );
    testApp.checkCdkNagCompliance(testApp.testStack);
  });

  describe('Auto-containment on a referenced roleArn with two of three approvers required', () => {
    const testApp = new MdaaTestApp();
    new BedrockAgentcoreRuntimeL3Construct(
      testApp.testStack,
      'runtime',
      autoContainRuntime(testApp, {
        roleArn: 'arn:aws:iam::test-account:role/existing-agent-role',
        containment: {
          autoContain: {
            approvers: [
              'arn:aws:iam::test-account:role/security-lead',
              'arn:aws:iam::test-account:role/on-call',
              'arn:aws:iam::test-account:user/incident-commander',
            ],
            minRequiredApprovals: 2,
          },
        },
      }),
    );
    testApp.checkCdkNagCompliance(testApp.testStack);
  });
  // Every signal, each with its own delivery role and FailedInvocations alarm on a created topic.
  describe('Auto-containment on denied calls, GuardDuty findings and two alarms, with a created topic', () => {
    const testApp = new MdaaTestApp();
    new BedrockAgentcoreRuntimeL3Construct(
      testApp.testStack,
      'runtime',
      autoContainRuntime(testApp, {
        alarms: { throttleCountThreshold: 100, createNotificationTopic: true },
        containment: {
          autoContain: {
            approvers: ['arn:aws:iam::test-account:role/security-lead'],
            guardDuty: { minSeverity: 4 },
            alarms: [
              { account: '111122223333', alarmName: 'dns-firewall-block-agent' },
              { account: '444455556666', alarmName: 'agent-error-rate' },
            ],
          },
        },
      }),
    );
    testApp.checkCdkNagCompliance(testApp.testStack);
  });

  describe('Auto-containment on a forwarded alarm only, for a referenced roleArn with an existing topic', () => {
    const testApp = new MdaaTestApp();
    new BedrockAgentcoreRuntimeL3Construct(
      testApp.testStack,
      'runtime',
      autoContainRuntime(testApp, {
        roleArn: 'arn:aws:iam::test-account:role/existing-agent-role',
        alarms: { throttleCountThreshold: 100, notificationTopicArn: 'arn:aws:sns:test-region:test-account:alerts' },
        containment: {
          autoContain: {
            deniedCalls: false,
            alarms: [{ account: '111122223333', alarmName: 'dns-firewall-block-agent' }],
          },
        },
      }),
    );
    testApp.checkCdkNagCompliance(testApp.testStack);
  });
});
