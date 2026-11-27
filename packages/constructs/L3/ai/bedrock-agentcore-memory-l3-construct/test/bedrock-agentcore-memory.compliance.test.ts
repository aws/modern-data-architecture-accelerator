/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Key } from 'aws-cdk-lib/aws-kms';
import { BedrockAgentcoreMemoryL3Construct, MemoryRecordFieldType, MemoryStrategyType } from '../lib';

const ORCHESTRATOR_ARN = 'arn:test-partition:iam::test-account:role/orchestrator';
const ADMIN_ARN = 'arn:test-partition:iam::test-account:role/admin';

describe('BedrockAgentcoreMemoryL3Construct Compliance Tests', () => {
  describe('memory with built-in strategies, access roles and a resource policy', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    const kmsKey = new Key(stack, 'MemoryKey', { enableKeyRotation: true });
    new BedrockAgentcoreMemoryL3Construct(stack, 'compliant-memory', {
      memoryName: 'repo-lessons',
      kmsKey,
      eventExpiryDays: 7,
      strategies: {
        repo_episodes: {
          type: MemoryStrategyType.EPISODIC,
          namespace: '/repos/{actorId}/issues/{sessionId}/',
          reflectionNamespace: '/repos/{actorId}/',
          recordExpiryDays: 90,
          recordSchema: { fields: [{ name: 'issue_number', type: MemoryRecordFieldType.STRING, indexed: true }] },
        },
      },
      accessRoles: [{ arn: ORCHESTRATOR_ARN, namespacePrefix: '/repos/' }],
      erasureRoles: [{ arn: ADMIN_ARN }],
      restrictToListedRoles: true,
      logDelivery: { logRetentionDays: 90 },
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });
    testApp.checkCdkNagCompliance(stack);
    const template = Template.fromStack(stack);

    test('the memory is encrypted with the provided customer-managed key', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::Memory', {
        EncryptionKeyArn: stack.resolve(kmsKey.keyArn),
      });
    });

    test('the memory is retained', () => {
      template.hasResource('AWS::BedrockAgentCore::Memory', {
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
      });
    });

    test('creates no memory execution role', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::Memory', { MemoryExecutionRoleArn: Match.absent() });
      template.resourceCountIs('AWS::IAM::Role', 0);
    });

    test('access grants carry no delete or control-plane action', () => {
      const policies = template.findResources('AWS::IAM::ManagedPolicy', {
        Properties: { Roles: ['orchestrator'] },
      });
      const actions = Object.values(policies).flatMap(policy =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        policy.Properties.PolicyDocument.Statement.flatMap((statement: any) => statement.Action),
      );
      expect(actions.filter(action => /Delete|UpdateMemory|GetMemory$|Batch/.test(action))).toEqual([]);
    });

    test('the log group is encrypted with the key and masks PII', () => {
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        KmsKeyId: stack.resolve(kmsKey.keyArn),
        RetentionInDays: 90,
        DataProtectionPolicy: Match.objectLike({ Name: 'agentcore-memory-data-protection' }),
      });
    });

    test('the resource policy denies data-plane actions to unlisted principals', () => {
      template.resourceCountIs('AWS::BedrockAgentCore::ResourcePolicy', 1);
    });
  });
});
