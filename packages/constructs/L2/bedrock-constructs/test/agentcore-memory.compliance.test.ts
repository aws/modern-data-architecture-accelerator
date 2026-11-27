/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { MdaaAgentcoreMemory, MemoryStrategyType } from '../lib';

const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:111111111111:key/1234abcd-12ab-34cd-56ef-1234567890ab';

describe('MdaaAgentcoreMemory Compliance Tests', () => {
  describe('memory with every strategy type', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new MdaaAgentcoreMemory(stack, 'compliant-memory', {
      naming: testApp.naming,
      memoryName: 'compliant-memory',
      kmsKeyArn: KMS_KEY_ARN,
      eventExpiryDays: 30,
      strategies: {
        facts: { type: MemoryStrategyType.SEMANTIC, namespace: '/facts/{actorId}/', recordExpiryDays: 90 },
        prefs: { type: MemoryStrategyType.USER_PREFERENCE, namespace: '/prefs/{actorId}/', recordExpiryDays: 90 },
        summaries: {
          type: MemoryStrategyType.SUMMARIZATION,
          namespace: '/summaries/{actorId}/{sessionId}/',
          recordExpiryDays: 'never',
        },
        episodes: {
          type: MemoryStrategyType.EPISODIC,
          namespace: '/episodes/{actorId}/{sessionId}/',
          reflectionNamespace: '/episodes/{actorId}/',
          recordExpiryDays: 'never',
        },
      },
    });
    testApp.checkCdkNagCompliance(stack);
    const template = Template.fromStack(stack);

    test('is encrypted with the customer-managed key', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::Memory', { EncryptionKeyArn: KMS_KEY_ARN });
    });

    test('renders the event expiry', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::Memory', { EventExpiryDuration: 30 });
    });

    test('is retained on deletion and replacement', () => {
      template.hasResource('AWS::BedrockAgentCore::Memory', {
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
      });
    });

    test('renders a record expiry on every strategy that does not keep records forever', () => {
      template.hasResourceProperties('AWS::BedrockAgentCore::Memory', {
        MemoryStrategies: [
          { SemanticMemoryStrategy: { RecordExpirySpecification: { RecordExpiryDurationDays: 90 } } },
          { UserPreferenceMemoryStrategy: { RecordExpirySpecification: { RecordExpiryDurationDays: 90 } } },
          { SummaryMemoryStrategy: { RecordExpirySpecification: Match.absent() } },
          { EpisodicMemoryStrategy: { RecordExpirySpecification: Match.absent() } },
        ],
      });
    });
  });

  test('rejects a memory without a customer-managed key', () => {
    const testApp = new MdaaTestApp();
    expect(
      () =>
        new MdaaAgentcoreMemory(testApp.testStack, 'no-key', {
          naming: testApp.naming,
          memoryName: 'no-key',
          kmsKeyArn: '',
          eventExpiryDays: 7,
        }),
    ).toThrow(/kmsKeyArn is required/);
  });
});
