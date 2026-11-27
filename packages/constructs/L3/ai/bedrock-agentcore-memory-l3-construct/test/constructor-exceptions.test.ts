/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Key } from 'aws-cdk-lib/aws-kms';
import { BedrockAgentcoreMemoryL3Construct, BedrockAgentcoreMemoryProps, MemoryStrategyType } from '../lib';

function build(props: Partial<BedrockAgentcoreMemoryProps>): void {
  const testApp = new MdaaTestApp();
  const stack = testApp.testStack;
  new BedrockAgentcoreMemoryL3Construct(stack, 'memory', {
    memoryName: 'repo-lessons',
    eventExpiryDays: 7,
    kmsKey: new Key(stack, 'MemoryKey', { enableKeyRotation: true }),
    naming: testApp.naming,
    roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    ...props,
  });
}

describe('BedrockAgentcoreMemoryL3Construct constructor exceptions', () => {
  test('a missing event expiry names the field', () => {
    expect(() => build({ eventExpiryDays: undefined as unknown as number })).toThrow(
      /Memory "repo-lessons" requires eventExpiryDays/,
    );
  });

  test('a strategy without a record expiry choice names the field', () => {
    expect(() =>
      build({
        strategies: {
          facts: {
            type: MemoryStrategyType.SEMANTIC,
            namespace: '/facts/',
            recordExpiryDays: undefined as unknown as number,
          },
        },
      }),
    ).toThrow(/strategy "facts" requires recordExpiryDays/);
  });

  test('an episodic reflection namespace that is not a prefix of the namespace names the field', () => {
    expect(() =>
      build({
        strategies: {
          episodes: {
            type: MemoryStrategyType.EPISODIC,
            namespace: '/repos/{actorId}/issues/{sessionId}/',
            reflectionNamespace: '/lessons/{actorId}/',
            recordExpiryDays: 90,
          },
        },
      }),
    ).toThrow(/strategy "episodes" reflectionNamespace "\/lessons\/\{actorId\}\/" must be a prefix of namespace/);
  });

  test('a namespacePrefix outside the normalized form is rejected', () => {
    expect(() =>
      build({ accessRoles: [{ arn: 'arn:test-partition:iam::test-account:role/r', namespacePrefix: '/repos' }] }),
    ).toThrow(/accessRoles\[0\] namespacePrefix "\/repos" must start and end with '\/'/);
  });

  test('a namespacePrefix variable other than a principal tag is rejected', () => {
    expect(() =>
      build({
        accessRoles: [
          { arn: 'arn:test-partition:iam::test-account:role/r', namespacePrefix: '/support/${aws:userid}/' },
        ],
      }),
    ).toThrow(/namespacePrefix "\/support\/\$\{aws:userid\}\/" must start and end with '\/'/);
  });

  test('a role listed twice in accessRoles is rejected', () => {
    expect(() =>
      build({
        accessRoles: [
          { arn: 'arn:test-partition:iam::test-account:role/r', namespacePrefix: '/a/' },
          { arn: 'arn:test-partition:iam::test-account:role/r', namespacePrefix: '/b/' },
        ],
      }),
    ).toThrow(/lists arn:arn:test-partition:iam::test-account:role\/r more than once in accessRoles/);
  });

  test('a role id listed twice in accessRoles is rejected', () => {
    expect(() =>
      build({ accessRoles: [{ id: 'generated-role-id:orchestrator' }, { id: 'generated-role-id:orchestrator' }] }),
    ).toThrow(/lists id:generated-role-id:orchestrator more than once in accessRoles/);
  });

  test('an immutable role referenced by id is rejected, naming the id', () => {
    expect(() => build({ accessRoles: [{ id: 'generated-role-id:orchestrator', immutable: true }] })).toThrow(
      /accessRoles references an SSO-managed, cross-account or immutable role \(generated-role-id:orchestrator\)/,
    );
  });

  test('a role listed twice in erasureRoles is rejected', () => {
    expect(() => build({ erasureRoles: [{ name: 'admin' }, { name: 'admin' }] })).toThrow(
      /lists name:admin more than once in erasureRoles/,
    );
  });

  test('an invalid principal tag key is rejected', () => {
    expect(() =>
      build({ accessRoles: [{ arn: 'arn:test-partition:iam::test-account:role/r', actorIdFromPrincipalTag: 'a b' }] }),
    ).toThrow(/actorIdFromPrincipalTag "a b" is not a valid IAM tag key/);
  });

  test('restrictToListedRoles without roles is rejected', () => {
    expect(() => build({ restrictToListedRoles: true })).toThrow(/would deny every data-plane call/);
  });

  test('an SSO-managed access role is rejected', () => {
    expect(() => build({ accessRoles: [{ name: 'sso-role', sso: true } as never] })).toThrow(
      /accessRoles references an SSO-managed, cross-account or immutable role/,
    );
  });

  test('a cross-account erasure role is rejected', () => {
    expect(() => build({ erasureRoles: [{ arn: 'arn:test-partition:iam::222222222222:role/admin' }] })).toThrow(
      /erasureRoles references an SSO-managed, cross-account or immutable role/,
    );
  });

  test('an invalid log retention is rejected', () => {
    expect(() => build({ logDelivery: { logRetentionDays: 8 } })).toThrow(/logDelivery.logRetentionDays/);
  });
});
