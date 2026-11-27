/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { Lazy } from 'aws-cdk-lib';
import { Key } from 'aws-cdk-lib/aws-kms';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import {
  BedrockAgentcoreMemoryL3Construct,
  BedrockAgentcoreMemoryProps,
  MEMORY_DATA_PLANE_ACTIONS,
  MEMORY_ERASURE_ACTIONS,
  MEMORY_EVENT_ACTIONS,
  MEMORY_RECORD_READ_ACTIONS,
  MemoryRecordFieldType,
  MemoryStrategyType,
} from '../lib';

const KEY_ARN = 'arn:test-partition:kms:test-region:test-account:key/1234abcd-12ab-34cd-56ef-1234567890ab';
const ORCHESTRATOR_ARN = 'arn:test-partition:iam::test-account:role/orchestrator';
const ADMIN_ARN = 'arn:test-partition:iam::test-account:role/admin';
const MEMORY_ARN = { 'Fn::GetAtt': [Match.stringLikeRegexp('^memoryMemory'), 'MemoryArn'] };

function synth(props: Omit<BedrockAgentcoreMemoryProps, 'kmsKey'>): Template {
  const testApp = new MdaaTestApp();
  const stack = testApp.testStack;
  new BedrockAgentcoreMemoryL3Construct(stack, 'memory', {
    kmsKey: Key.fromKeyArn(stack, 'MemoryKey', KEY_ARN),
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    ...props,
  });
  return Template.fromStack(stack);
}

const episodic = {
  type: MemoryStrategyType.EPISODIC,
  namespace: '/repos/{actorId}/issues/{sessionId}/',
  reflectionNamespace: '/repos/{actorId}/',
  recordExpiryDays: 90,
};

describe('BedrockAgentcoreMemoryL3Construct', () => {
  describe('access roles', () => {
    const template = synth({
      memoryName: 'repo-lessons',
      eventExpiryDays: 7,
      strategies: { repo_episodes: episodic },
      accessRoles: [
        { arn: ORCHESTRATOR_ARN, namespacePrefix: '/repos/', actorIdFromPrincipalTag: 'actor' },
        { arn: 'arn:test-partition:iam::test-account:role/reader' },
      ],
    });

    test('grants events, record reads and key use on this memory only', () => {
      template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
        Roles: ['orchestrator'],
        PolicyDocument: {
          Statement: [
            {
              Sid: 'MemoryEvents',
              Effect: 'Allow',
              Action: MEMORY_EVENT_ACTIONS,
              Resource: MEMORY_ARN,
              Condition: { StringEquals: { 'bedrock-agentcore:actorId': '${aws:PrincipalTag/actor}' } },
            },
            {
              Sid: 'MemoryRecordReads',
              Effect: 'Allow',
              // Inlined rather than imported, so granting GetMemoryRecord under the prefix fails this test.
              Action: ['bedrock-agentcore:RetrieveMemoryRecords', 'bedrock-agentcore:ListMemoryRecords'],
              Resource: MEMORY_ARN,
              Condition: { StringLike: { 'bedrock-agentcore:namespace': '/repos/*' } },
            },
            {
              Sid: 'MemoryRecordReadsByPath',
              Effect: 'Allow',
              Action: ['bedrock-agentcore:RetrieveMemoryRecords', 'bedrock-agentcore:ListMemoryRecords'],
              Resource: MEMORY_ARN,
              Condition: { StringLike: { 'bedrock-agentcore:namespacePath': '/repos/*' } },
            },
            {
              Sid: 'MemoryKeyUseViaAgentCore',
              Effect: 'Allow',
              // Inlined rather than imported, so a widened grant fails this test.
              Action: ['kms:Decrypt', 'kms:GenerateDataKey', 'kms:GenerateDataKeyWithoutPlaintext', 'kms:DescribeKey'],
              Resource: KEY_ARN,
              Condition: { StringEquals: { 'kms:ViaService': 'bedrock-agentcore.test-region.amazonaws.com' } },
            },
          ],
        },
      });
    });

    test('grants a namespace-scoped role no read of a record by ID, which the namespace condition does not admit', () => {
      const policies = Object.values(template.findResources('AWS::IAM::ManagedPolicy')).filter(policy =>
        JSON.stringify(policy.Properties.Roles).includes('orchestrator'),
      );
      expect(policies).toHaveLength(1);
      expect(JSON.stringify(policies[0].Properties.PolicyDocument)).not.toContain('bedrock-agentcore:GetMemoryRecord');
    });

    test('grants no read by hierarchy path without a namespacePrefix', () => {
      const policies = Object.values(template.findResources('AWS::IAM::ManagedPolicy')).filter(policy =>
        JSON.stringify(policy.Properties.Roles).includes('reader'),
      );
      expect(policies).toHaveLength(1);
      expect(JSON.stringify(policies[0].Properties.PolicyDocument)).not.toContain('MemoryRecordReadsByPath');
    });

    test('renders no conditions when neither scope is set', () => {
      template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
        Roles: ['reader'],
        PolicyDocument: {
          Statement: Match.arrayWith([
            { Sid: 'MemoryEvents', Effect: 'Allow', Action: MEMORY_EVENT_ACTIONS, Resource: MEMORY_ARN },
            { Sid: 'MemoryRecordReads', Effect: 'Allow', Action: MEMORY_RECORD_READ_ACTIONS, Resource: MEMORY_ARN },
          ]),
        },
      });
    });

    test('creates no resource policy unless asked', () => {
      template.resourceCountIs('AWS::BedrockAgentCore::ResourcePolicy', 0);
    });
  });

  test('forwards the strategies to the memory', () => {
    const template = synth({
      memoryName: 'repo-lessons',
      eventExpiryDays: 7,
      strategies: {
        repo_episodes: {
          ...episodic,
          recordSchema: { fields: [{ name: 'issue_number', type: MemoryRecordFieldType.STRING, indexed: true }] },
        },
      },
    });
    template.hasResourceProperties('AWS::BedrockAgentCore::Memory', {
      EventExpiryDuration: 7,
      IndexedKeys: [{ Key: 'issue_number', Type: 'STRING' }],
      MemoryStrategies: [
        {
          EpisodicMemoryStrategy: Match.objectLike({
            Name: 'repo_episodes',
            NamespaceTemplates: ['/repos/{actorId}/issues/{sessionId}/'],
            ReflectionConfiguration: { NamespaceTemplates: ['/repos/{actorId}/'] },
            RecordExpirySpecification: { RecordExpiryDurationDays: 90 },
            MemoryRecordSchema: {
              MetadataSchema: [{ Key: 'issue_number', Type: 'STRING', ExtractionType: 'STRICTLY_CONSISTENT' }],
            },
          }),
        },
      ],
    });
  });

  test('passes the description through to the memory', () => {
    const template = synth({ memoryName: 'repo-lessons', eventExpiryDays: 7, description: 'Lessons per repository' });
    template.hasResourceProperties('AWS::BedrockAgentCore::Memory', { Description: 'Lessons per repository' });
  });

  test('erasure roles get the delete path and the lists needed to find what to delete', () => {
    const template = synth({
      memoryName: 'repo-lessons',
      eventExpiryDays: 7,
      erasureRoles: [{ arn: ADMIN_ARN }],
    });
    template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      Roles: ['admin'],
      PolicyDocument: {
        Statement: [
          { Sid: 'MemoryErasure', Effect: 'Allow', Action: MEMORY_ERASURE_ACTIONS, Resource: MEMORY_ARN },
          {
            Sid: 'MemoryKeyUseViaAgentCore',
            Effect: 'Allow',
            // Inlined rather than imported, so a dropped or widened grant fails this test.
            Action: ['kms:Decrypt', 'kms:GenerateDataKey', 'kms:GenerateDataKeyWithoutPlaintext', 'kms:DescribeKey'],
            Resource: KEY_ARN,
            Condition: { StringEquals: { 'kms:ViaService': 'bedrock-agentcore.test-region.amazonaws.com' } },
          },
        ],
      },
    });
  });

  test('keys each role policy by its role, so removing one role leaves the others unchanged', () => {
    const policyIdsByRole = (accessRoles: BedrockAgentcoreMemoryProps['accessRoles']) =>
      Object.fromEntries(
        Object.entries(
          synth({ memoryName: 'repo-lessons', eventExpiryDays: 7, accessRoles }).findResources(
            'AWS::IAM::ManagedPolicy',
          ),
        ).map(([logicalId, policy]) => [JSON.stringify(policy.Properties.Roles), logicalId]),
      );
    const both = policyIdsByRole([
      { arn: ORCHESTRATOR_ARN },
      { arn: 'arn:test-partition:iam::test-account:role/reader' },
    ]);
    const readerOnly = policyIdsByRole([{ arn: 'arn:test-partition:iam::test-account:role/reader' }]);
    expect(readerOnly['["reader"]']).toBeDefined();
    expect(readerOnly['["reader"]']).toBe(both['["reader"]']);
  });

  test('keys a role read from SSM by its resolved reference, so the key does not depend on token order', () => {
    const policyIds = (tokensBefore: number) => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;
      // Tokens created earlier shift the token numbers of everything created after them.
      Array.from({ length: tokensBefore }, (_, index) => Lazy.string({ produce: () => `unused-${index}` }));
      const roleId = StringParameter.valueForStringParameter(stack, '/test/generated-role/orchestrator/id');
      new BedrockAgentcoreMemoryL3Construct(stack, 'memory', {
        memoryName: 'repo-lessons',
        eventExpiryDays: 7,
        kmsKey: Key.fromKeyArn(stack, 'MemoryKey', KEY_ARN),
        naming: testApp.naming,
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        accessRoles: [{ id: roleId }],
      });
      return Object.keys(Template.fromStack(stack).findResources('AWS::IAM::ManagedPolicy'));
    };
    expect(policyIds(0)).toEqual(policyIds(5));
  });

  test('restrictToListedRoles denies data-plane actions to every other principal', () => {
    const template = synth({
      memoryName: 'repo-lessons',
      eventExpiryDays: 7,
      accessRoles: [{ arn: ORCHESTRATOR_ARN }],
      erasureRoles: [{ arn: ADMIN_ARN }],
      restrictToListedRoles: true,
    });
    const policies = template.findResources('AWS::BedrockAgentCore::ResourcePolicy');
    expect(Object.keys(policies)).toHaveLength(1);
    // Retained like the memory, so a memory removed from config keeps denying unlisted principals.
    expect(Object.values(policies)[0]).toMatchObject({ DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
    // The policy renders as an Fn::Join around the memory ARN token; put a placeholder in its place to parse it.
    const parts: unknown[] = Object.values(policies)[0].Properties.Policy['Fn::Join'][1];
    const document = JSON.parse(parts.map(part => (typeof part === 'string' ? part : 'MEMORY_ARN')).join(''));
    expect(document.Statement).toEqual([
      {
        Sid: 'DenyUnlistedPrincipals',
        Effect: 'Deny',
        Principal: '*',
        Action: [...MEMORY_DATA_PLANE_ACTIONS],
        Resource: 'MEMORY_ARN',
        Condition: {
          ArnNotEquals: { 'aws:PrincipalArn': [ORCHESTRATOR_ARN, ADMIN_ARN] },
          // Exempts AWS service principals, so the service's own calls are not denied.
          BoolIfExists: { 'aws:PrincipalIsAWSService': 'false' },
        },
      },
    ]);
    expect(document.Statement[0].Action).toContain('bedrock-agentcore:IngestData');
    const controlPlane = /^bedrock-agentcore:(GetMemory|UpdateMemory|DeleteMemory)$/;
    expect(document.Statement[0].Action.filter((action: string) => controlPlane.test(action))).toEqual([]);
  });

  describe('per-actor scoping', () => {
    function synthStack(props: Omit<BedrockAgentcoreMemoryProps, 'kmsKey' | 'memoryName' | 'eventExpiryDays'>) {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;
      new BedrockAgentcoreMemoryL3Construct(stack, 'memory', {
        memoryName: 'support-memory',
        eventExpiryDays: 30,
        kmsKey: Key.fromKeyArn(stack, 'MemoryKey', KEY_ARN),
        naming: testApp.naming,
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        ...props,
      });
      return stack;
    }

    test('a principal-tag segment in namespacePrefix scopes record reads to the caller', () => {
      const stack = synthStack({
        accessRoles: [
          {
            arn: ORCHESTRATOR_ARN,
            actorIdFromPrincipalTag: 'support-user',
            namespacePrefix: '/support/${aws:PrincipalTag/support-user}/',
          },
        ],
      });
      const template = Template.fromStack(stack);
      template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Sid: 'MemoryRecordReads',
              Condition: {
                StringLike: { 'bedrock-agentcore:namespace': '/support/${aws:PrincipalTag/support-user}/*' },
              },
            }),
          ]),
        },
      });
      const annotations = Annotations.fromStack(stack);
      annotations.hasNoWarning('*', Match.stringLikeRegexp('record reads are not'));
    });

    test('warns when events are actor-bound but record reads are not', () => {
      const stack = synthStack({ accessRoles: [{ arn: ORCHESTRATOR_ARN, actorIdFromPrincipalTag: 'support-user' }] });
      const annotations = Annotations.fromStack(stack);
      annotations.hasWarning('*', Match.stringLikeRegexp('record reads are not'));
    });

    test('warns when one role is in both accessRoles and erasureRoles', () => {
      const stack = synthStack({ accessRoles: [{ arn: ORCHESTRATOR_ARN }], erasureRoles: [{ arn: ORCHESTRATOR_ARN }] });
      const annotations = Annotations.fromStack(stack);
      annotations.hasWarning('*', Match.stringLikeRegexp('in both accessRoles and erasureRoles'));
    });
  });

  describe('log delivery', () => {
    test('defaults to an indefinitely retained, PII-masked log group', () => {
      const template = synth({
        memoryName: 'repo-lessons',
        eventExpiryDays: 7,
        logDelivery: { dataProtection: { additionalIdentifiers: ['DriversLicense-US'] } },
      });
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: Match.stringLikeRegexp(
          '^/aws/vendedlogs/bedrock-agentcore/memory/APPLICATION_LOGS/.*memory-repo-lessons$',
        ),
        KmsKeyId: KEY_ARN,
        RetentionInDays: Match.absent(),
        DataProtectionPolicy: {
          Statement: Match.arrayWith([
            Match.objectLike({
              DataIdentifier: Match.arrayWith(['arn:aws:dataprotection::aws:data-identifier/DriversLicense-US']),
            }),
          ]),
        },
      });
      template.hasResourceProperties('AWS::Logs::DeliverySource', {
        LogType: 'APPLICATION_LOGS',
        ResourceArn: MEMORY_ARN,
      });
      template.resourceCountIs('AWS::Logs::Delivery', 1);
    });

    test('can be turned off', () => {
      const template = synth({ memoryName: 'repo-lessons', eventExpiryDays: 7, logDelivery: { enabled: false } });
      template.resourceCountIs('AWS::Logs::LogGroup', 0);
      template.resourceCountIs('AWS::Logs::Delivery', 0);
    });
  });
});
