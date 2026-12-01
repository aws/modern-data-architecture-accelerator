/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { sanitizePolicyName, validatePolicyDescription } from '../lib';

describe('sanitizePolicyName', () => {
  test('passes through a name already in the allowed charset', () => {
    expect(sanitizePolicyName('allow_read_tools', 'Policy')).toBe('allow_read_tools');
  });

  test('maps hyphens (MDAA naming delimiter) to underscores', () => {
    expect(sanitizePolicyName('test-org-test-env-test-module-tool-authz', 'Policy')).toBe(
      'test_org_test_env_test_module_tool_authz',
    );
  });

  test('maps any non-alphanumeric/underscore character to an underscore', () => {
    expect(sanitizePolicyName('my.policy', 'Policy')).toBe('my_policy');
  });

  test('throws when the sanitized name does not start with a letter', () => {
    expect(() => sanitizePolicyName('123-policy', 'Policy')).toThrow(
      /Unable to derive a valid Bedrock AgentCore Policy name/,
    );
  });

  test('includes the resource kind in the error message', () => {
    expect(() => sanitizePolicyName('123', 'PolicyEngine')).toThrow(/Bedrock AgentCore PolicyEngine name/);
  });
});

describe('validatePolicyDescription', () => {
  test('accepts an undefined/null description (none supplied)', () => {
    expect(() => validatePolicyDescription(undefined)).not.toThrow();
    expect(() => validatePolicyDescription(null as unknown as string)).not.toThrow();
  });

  test('accepts a description within the 1-4096 character range', () => {
    expect(() => validatePolicyDescription('a')).not.toThrow();
    expect(() => validatePolicyDescription('a'.repeat(4096))).not.toThrow();
  });

  test('throws on an empty description', () => {
    expect(() => validatePolicyDescription('')).toThrow(/description must be between 1 and 4096 characters/);
  });

  test('throws on a description over 4096 characters', () => {
    expect(() => validatePolicyDescription('a'.repeat(4097))).toThrow(
      /description must be between 1 and 4096 characters/,
    );
  });

  test('prefixes the error with the supplied resource context', () => {
    expect(() => validatePolicyDescription('', 'Policy "allow-read-tools"')).toThrow(
      /^Policy "allow-read-tools" description must be between/,
    );
  });
});
