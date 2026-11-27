/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MemoryStrategyType } from '@aws-mdaa/bedrock-agentcore-memory-l3-construct';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { BedrockBuilderL3Construct, NamedGatewayProps, NamedMemoryProps } from '../lib';

// Exercises the bedrock-builder orchestration of AgentCore memories: the module CMK is injected, the
// vended-log-delivery key grant is added for a memory-only module, and the SSM contract is published.

function synth(memories: NamedMemoryProps, kmsKeyArn?: string, gateways?: NamedGatewayProps): Template {
  const testApp = new MdaaTestApp();
  const stack = testApp.testStack;
  new BedrockBuilderL3Construct(stack, 'bedrock-builder', {
    dataAdminRoles: [{ arn: 'arn:test-partition:iam::test-account:role/test-role' }],
    roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    naming: testApp.naming,
    kmsKeyArn,
    memories,
    gateways,
  });
  return Template.fromStack(stack);
}

const memories: NamedMemoryProps = {
  'repo-lessons': {
    eventExpiryDays: 7,
    strategies: {
      repo_episodes: {
        type: MemoryStrategyType.EPISODIC,
        namespace: '/repos/{actorId}/issues/{sessionId}/',
        reflectionNamespace: '/repos/{actorId}/',
        recordExpiryDays: 90,
      },
    },
    accessRoles: [{ arn: 'arn:test-partition:iam::test-account:role/orchestrator' }],
  },
  'short-term': { eventExpiryDays: 3 },
};

describe('BedrockBuilderL3Construct memories', () => {
  const template = synth(memories);

  test('creates one memory per entry, encrypted with the module key', () => {
    template.resourceCountIs('AWS::BedrockAgentCore::Memory', 2);
    const keys = template.findResources('AWS::KMS::Key');
    const keyLogicalId = Object.keys(keys)[0];
    template.allResourcesProperties('AWS::BedrockAgentCore::Memory', {
      EncryptionKeyArn: { 'Fn::GetAtt': [keyLogicalId, 'Arn'] },
    });
  });

  test('publishes each memory ARN and id to SSM', () => {
    ['repo-lessons', 'short-term'].forEach(name => {
      ['arn', 'id'].forEach(attribute => {
        template.hasResourceProperties('AWS::SSM::Parameter', {
          Name: `/test-org/test-domain/test-module/memory/${name}/${attribute}`,
        });
      });
    });
  });

  test('adds the vended log delivery grant to the module key without any gateway', () => {
    template.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AllowGatewayVendedLogDeliveryEncryption',
            Principal: { Service: 'delivery.logs.amazonaws.com' },
          }),
        ]),
      },
    });
  });

  test('adds the vended log delivery grant once for a module with gateways and memories', () => {
    const customJwt = {
      customJwt: {
        discoveryUrl: 'https://example.com/.well-known/openid-configuration',
        allowedAudience: ['my-audience'],
      },
    };
    const combined = synth(memories, undefined, {
      'gw-a': { authorizerConfiguration: customJwt },
      'gw-b': { authorizerConfiguration: customJwt },
    });
    combined.resourceCountIs('AWS::BedrockAgentCore::Gateway', 2);
    combined.resourceCountIs('AWS::BedrockAgentCore::Memory', 2);
    const keys = Object.values(combined.findResources('AWS::KMS::Key'));
    expect(keys).toHaveLength(1);
    const grants = keys[0].Properties.KeyPolicy.Statement.filter(
      (statement: { Sid?: string }) => statement.Sid === 'AllowGatewayVendedLogDeliveryEncryption',
    );
    expect(grants).toHaveLength(1);
  });

  test('uses an existing module key when kmsKeyArn is set', () => {
    const keyArn = 'arn:test-partition:kms:test-region:test-account:key/1234abcd-12ab-34cd-56ef-1234567890ab';
    const imported = synth({ 'short-term': { eventExpiryDays: 3 } }, keyArn);
    imported.resourceCountIs('AWS::KMS::Key', 0);
    imported.hasResourceProperties('AWS::BedrockAgentCore::Memory', { EncryptionKeyArn: keyArn });
  });

  test('a module whose only memories turn log delivery off adds no vended log delivery grant', () => {
    const quiet = synth({ 'short-term': { eventExpiryDays: 3, logDelivery: { enabled: false } } });
    quiet.resourceCountIs('AWS::BedrockAgentCore::Memory', 1);
    quiet.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.not(Match.arrayWith([Match.objectLike({ Sid: 'AllowGatewayVendedLogDeliveryEncryption' })])),
      },
    });
  });

  test('a module without gateways or memories adds no vended log delivery grant', () => {
    const empty = synth({});
    empty.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.not(Match.arrayWith([Match.objectLike({ Sid: 'AllowGatewayVendedLogDeliveryEncryption' })])),
      },
    });
  });
});
