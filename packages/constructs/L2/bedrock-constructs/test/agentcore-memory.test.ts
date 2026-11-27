/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  MdaaAgentcoreMemory,
  MdaaAgentcoreMemoryProps,
  MemoryRecordFieldType,
  MemoryStrategyType,
  sanitizeMemoryName,
} from '../lib';

const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:111111111111:key/1234abcd-12ab-34cd-56ef-1234567890ab';

function synth(props: Omit<MdaaAgentcoreMemoryProps, 'naming'>): Template {
  const testApp = new MdaaTestApp();
  new MdaaAgentcoreMemory(testApp.testStack, 'memory', { naming: testApp.naming, ...props });
  return Template.fromStack(testApp.testStack);
}

describe('MdaaAgentcoreMemory', () => {
  test('short-term only memory renders no strategies', () => {
    const template = synth({ memoryName: 'short-term', kmsKeyArn: KMS_KEY_ARN, eventExpiryDays: 3 });
    template.hasResourceProperties('AWS::BedrockAgentCore::Memory', {
      EventExpiryDuration: 3,
      MemoryStrategies: Match.absent(),
      MemoryExecutionRoleArn: Match.absent(),
      IndexedKeys: Match.absent(),
    });
  });

  test('derives an MDAA name in the memory name charset', () => {
    const testApp = new MdaaTestApp();
    new MdaaAgentcoreMemory(testApp.testStack, 'memory', {
      naming: testApp.naming,
      memoryName: 'repo-lessons',
      kmsKeyArn: KMS_KEY_ARN,
      eventExpiryDays: 7,
      description: 'Lessons per repository',
    });
    const memory = Object.values(
      Template.fromStack(testApp.testStack).findResources('AWS::BedrockAgentCore::Memory'),
    )[0];
    expect(memory.Properties.Name).toMatch(/^[a-zA-Z]\w{0,47}$/);
    expect(memory.Properties.Name).toBe(sanitizeMemoryName(testApp.naming.resourceName('repo-lessons', 48)));
    expect(memory.Properties.Description).toBe('Lessons per repository');
  });

  test('publishes the memory ARN and id to SSM and as stack outputs', () => {
    const template = synth({ memoryName: 'repo-lessons', kmsKeyArn: KMS_KEY_ARN, eventExpiryDays: 7 });
    const memoryAttribute = (attribute: string) => ({ 'Fn::GetAtt': [Match.stringLikeRegexp('^memory'), attribute] });
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/test-org/test-domain/test-module/memory/repo-lessons/arn',
      Value: memoryAttribute('MemoryArn'),
    });
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/test-org/test-domain/test-module/memory/repo-lessons/id',
      Value: memoryAttribute('MemoryId'),
    });
    template.hasOutput('*', { Value: memoryAttribute('MemoryArn') });
    template.hasOutput('*', { Value: memoryAttribute('MemoryId') });
  });

  test('renders an episodic strategy with its namespace templates and record schema', () => {
    const template = synth({
      memoryName: 'repo-lessons',
      kmsKeyArn: KMS_KEY_ARN,
      eventExpiryDays: 7,
      strategies: {
        repo_episodes: {
          type: MemoryStrategyType.EPISODIC,
          description: 'What the agent tried',
          namespace: '/repos/{actorId}/issues/{sessionId}/',
          reflectionNamespace: '/repos/{actorId}/',
          recordExpiryDays: 90,
          recordSchema: {
            fields: [
              { name: 'issue_number', type: MemoryRecordFieldType.STRING, indexed: true },
              { name: 'topic', type: MemoryRecordFieldType.STRING, definition: 'Area of the codebase' },
            ],
          },
        },
      },
    });
    template.hasResourceProperties('AWS::BedrockAgentCore::Memory', {
      IndexedKeys: [{ Key: 'issue_number', Type: 'STRING' }],
      MemoryStrategies: [
        {
          EpisodicMemoryStrategy: {
            Name: 'repo_episodes',
            Description: 'What the agent tried',
            NamespaceTemplates: ['/repos/{actorId}/issues/{sessionId}/'],
            Namespaces: Match.absent(),
            ReflectionConfiguration: { NamespaceTemplates: ['/repos/{actorId}/'] },
            RecordExpirySpecification: { RecordExpiryDurationDays: 90 },
            MemoryRecordSchema: {
              MetadataSchema: [
                { Key: 'issue_number', Type: 'STRING', ExtractionType: 'STRICTLY_CONSISTENT' },
                {
                  Key: 'topic',
                  Type: 'STRING',
                  ExtractionType: 'LLM_INFERRED',
                  ExtractionConfig: { LlmExtractionConfig: { Definition: 'Area of the codebase' } },
                },
              ],
            },
          },
        },
      ],
    });
  });

  test('deduplicates indexed keys across strategies', () => {
    const field = { name: 'tenant', type: MemoryRecordFieldType.STRING, indexed: true };
    const template = synth({
      memoryName: 'indexed',
      kmsKeyArn: KMS_KEY_ARN,
      eventExpiryDays: 7,
      strategies: {
        a: {
          type: MemoryStrategyType.SEMANTIC,
          namespace: '/a/',
          recordExpiryDays: 31,
          recordSchema: { fields: [field] },
        },
        b: {
          type: MemoryStrategyType.USER_PREFERENCE,
          namespace: '/b/',
          recordExpiryDays: 31,
          recordSchema: { fields: [field] },
        },
      },
    });
    template.hasResourceProperties('AWS::BedrockAgentCore::Memory', {
      IndexedKeys: [{ Key: 'tenant', Type: 'STRING' }],
    });
  });
});
