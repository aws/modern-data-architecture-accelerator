/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertUniquePolicyNames,
  assertUniqueScopedPolicyNames,
  CedarTokenResolver,
  derivePolicyName,
  readCedarFile,
  substituteCedarTokens,
} from '../lib';

const resolver: CedarTokenResolver = {
  gatewayArn: 'arn:test-partition:bedrock-agentcore:test-region:test-account:gateway/gw-abc',
  targetName: key => `resolved-${key}`,
};

describe('readCedarFile', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cedar-utils-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('returns the file contents verbatim', () => {
    const file = join(dir, 'p.cedar');
    writeFileSync(file, 'permit (principal, action, resource);\n');
    expect(readCedarFile('p', file)).toBe('permit (principal, action, resource);\n');
  });

  test('names the policy and the path when the file cannot be read', () => {
    expect(() => readCedarFile('p', join(dir, 'missing.cedar'))).toThrow(
      /Policy "p" cedarFile ".*missing\.cedar" could not be read/,
    );
  });
});

describe('derivePolicyName', () => {
  const naming = new MdaaTestApp().naming;

  test('without a scope, names the policy from the key alone', () => {
    expect(derivePolicyName(naming, 'p')).toBe('test_org_test_env_test_domain_test_module_p');
  });

  test('with a scope, names the policy from scope and key, so one key under two scopes differs', () => {
    expect(derivePolicyName(naming, 'p', 'g')).toBe('test_org_test_env_test_domain_test_module_g_p');
    expect(derivePolicyName(naming, 'p', 'g1')).not.toBe(derivePolicyName(naming, 'p', 'g2'));
  });
});

describe('assertUniquePolicyNames', () => {
  const naming = new MdaaTestApp().naming;

  test('accepts distinct keys', () => {
    expect(() => assertUniquePolicyNames(naming, ['a', 'b'])).not.toThrow();
  });

  test('accepts no keys', () => {
    expect(() => assertUniquePolicyNames(naming, [])).not.toThrow();
  });

  test('names the first colliding pair when two keys sanitize to the same policy name', () => {
    expect(() => assertUniquePolicyNames(naming, ['a.b', 'a_b'])).toThrow(
      /Policy names collide: keys "a.b" and "a_b" both resolve to policy name/,
    );
    expect(() => assertUniquePolicyNames(naming, ['a.b', 'a_b'])).toThrow(
      /policy name "[^"]+"\. Policy names must be unique within the account; rename one of the policy keys\.$/,
    );
  });
});

describe('assertUniqueScopedPolicyNames', () => {
  const naming = new MdaaTestApp().naming;

  test('accepts the same key under different scopes', () => {
    expect(() =>
      assertUniqueScopedPolicyNames(naming, [
        { policyName: 'p', nameScope: 'g1' },
        { policyName: 'p', nameScope: 'g2' },
      ]),
    ).not.toThrow();
  });

  test('names both scope/key pairs when different scopes join to the same policy name', () => {
    expect(() =>
      assertUniqueScopedPolicyNames(naming, [
        { policyName: 'admin-read', nameScope: 'billing' },
        { policyName: 'read', nameScope: 'billing-admin' },
      ]),
    ).toThrow(/gateway "billing" policy "admin-read" and gateway "billing-admin" policy "read" both resolve/);
  });

  test('keeps the full message text, and omits the gateway for an unscoped entry', () => {
    expect(() => assertUniqueScopedPolicyNames(naming, [{ policyName: 'a.b' }, { policyName: 'a_b' }])).toThrow(
      /^Policy names collide: policy "a\.b" and policy "a_b" both resolve to policy name "[^"]+"\. AWS requires policy names to be unique within the account; rename one of the policy keys\.$/,
    );
  });
});

describe('substituteCedarTokens', () => {
  test('returns a file with no token unchanged and never calls resolve', () => {
    const resolve = jest.fn(() => resolver);
    expect(substituteCedarTokens('p', 'permit (principal, action, resource);', resolve)).toBe(
      'permit (principal, action, resource);',
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  test('rejects an unrecognized token without calling resolve', () => {
    const resolve = jest.fn(() => resolver);
    expect(() => substituteCedarTokens('p', 'resource == X::"{{gateway_ARN}}"', resolve)).toThrow(
      /Policy "p" cedarFile contains an unrecognized token "\{\{gateway_ARN\}\}"/,
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  test('substitutes {{gateway_arn}} and every {{target:<key>}}, trimming the key', () => {
    const out = substituteCedarTokens(
      'p',
      'a "{{gateway_arn}}" b "{{target:one}}" c "{{target: two }}" d "{{gateway_arn}}"',
      () => resolver,
    );
    expect(out).toBe(`a "${resolver.gatewayArn}" b "resolved-one" c "resolved-two" d "${resolver.gatewayArn}"`);
  });

  test('calls resolve once per file, only when a canonical token is present', () => {
    const resolve = jest.fn(() => resolver);
    substituteCedarTokens('p', '{{gateway_arn}} {{target:a}} {{target:b}}', resolve);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  test('rejects a {{target:}} token with an empty key', () => {
    expect(() => substituteCedarTokens('p', '{{gateway_arn}} {{target: }}', () => resolver)).toThrow(
      /Policy "p" cedarFile has a \{\{target:<key>\}\} token with an empty key/,
    );
  });

  test('rejects a token left over after substitution', () => {
    expect(() => substituteCedarTokens('p', '{{gateway_arn}} {{typo}}', () => resolver)).toThrow(
      /still contains an unsubstituted token "\{\{typo\}\}" after token substitution/,
    );
  });

  test('propagates an error thrown by resolve or targetName', () => {
    expect(() =>
      substituteCedarTokens('p', '{{gateway_arn}}', () => {
        throw new Error('no reference configured');
      }),
    ).toThrow(/no reference configured/);
    expect(() =>
      substituteCedarTokens('p', '{{target:x}}', () => ({
        ...resolver,
        targetName: () => {
          throw new Error('unknown target x');
        },
      })),
    ).toThrow(/unknown target x/);
  });
});
