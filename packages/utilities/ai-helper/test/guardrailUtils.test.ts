/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  GUARDRAIL_ARN_PATTERN,
  GUARDRAIL_DRAFT_VERSION,
  GUARDRAIL_ID_PATTERN,
  GUARDRAIL_NUMBERED_VERSION_PATTERN,
  GUARDRAIL_PROFILE_ID_PATTERN,
  GUARDRAIL_VERSION_PATTERN,
} from '../lib';

describe('Guardrail patterns', () => {
  test('GUARDRAIL_DRAFT_VERSION is the literal version name model requests use', () => {
    expect(GUARDRAIL_DRAFT_VERSION).toBe('DRAFT');
  });

  test.each([
    ['GUARDRAIL_ID_PATTERN', GUARDRAIL_ID_PATTERN, ['abc123'], ['ABC123', 'gr-abc123', 'abc123:1', '']],
    [
      'GUARDRAIL_ARN_PATTERN',
      GUARDRAIL_ARN_PATTERN,
      [
        'arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123',
        'arn:aws-us-gov:bedrock:us-gov-west-1:123456789012:guardrail/abc123',
      ],
      [
        'arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1',
        'arn:aws:bedrock:us-east-1:test-account:guardrail/abc123',
        'arn:aws:bedrock:us-east-1:123456789012:guardrail-profile/us.guardrail.v1:0',
      ],
    ],
    [
      'GUARDRAIL_NUMBERED_VERSION_PATTERN',
      GUARDRAIL_NUMBERED_VERSION_PATTERN,
      ['1', '99999999'],
      ['0', 'DRAFT', '123456789', '1.0'],
    ],
    [
      'GUARDRAIL_VERSION_PATTERN',
      GUARDRAIL_VERSION_PATTERN,
      [GUARDRAIL_DRAFT_VERSION, '1', '99999999'],
      ['draft', '0', '123456789'],
    ],
    [
      'GUARDRAIL_PROFILE_ID_PATTERN',
      GUARDRAIL_PROFILE_ID_PATTERN,
      ['us.guardrail.v1:0', 'apac.guardrail.v1:0'],
      ['us.guardrail.v1', 'arn:aws:bedrock:us-east-1:123456789012:guardrail-profile/us.guardrail.v1:0'],
    ],
  ])('%s accepts its documented form and rejects others', (_, pattern, accepted, rejected) => {
    accepted.forEach(value => expect(pattern.test(value)).toBe(true));
    rejected.forEach(value => expect(pattern.test(value)).toBe(false));
  });
});
