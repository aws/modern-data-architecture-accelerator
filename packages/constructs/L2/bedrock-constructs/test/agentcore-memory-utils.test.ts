/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  buildMemoryStrategy,
  MemoryRecordFieldType,
  MemoryStrategyProps,
  MemoryStrategyType,
  resolveRecordExpiryDays,
  sanitizeMemoryName,
  validateEventExpiryDays,
  validateMemoryDescription,
  validateMemoryStrategies,
  validateMemoryStrategy,
  validateNamespaceTemplate,
} from '../lib';

const semantic = (overrides: Partial<MemoryStrategyProps> = {}): MemoryStrategyProps => ({
  type: MemoryStrategyType.SEMANTIC,
  namespace: '/facts/{actorId}/',
  recordExpiryDays: 90,
  ...overrides,
});

const episodic = (overrides: Partial<MemoryStrategyProps> = {}): MemoryStrategyProps => ({
  type: MemoryStrategyType.EPISODIC,
  namespace: '/repos/{actorId}/issues/{sessionId}/',
  reflectionNamespace: '/repos/{actorId}/',
  recordExpiryDays: 90,
  ...overrides,
});

describe('sanitizeMemoryName', () => {
  test('replaces characters outside the charset with underscores', () => {
    expect(sanitizeMemoryName('org-env-repo.lessons')).toBe('org_env_repo_lessons');
  });
  test('rejects a name that does not start with a letter', () => {
    expect(() => sanitizeMemoryName('1-memory')).toThrow(/must start with a letter/);
  });
});

describe('validateEventExpiryDays', () => {
  test.each([3, 7, 3650])('accepts %p', days => {
    expect(() => validateEventExpiryDays('m', days)).not.toThrow();
  });
  test.each([undefined, 2, 3651, 7.5])('rejects %p', days => {
    expect(() => validateEventExpiryDays('m', days)).toThrow(/Memory "m" requires eventExpiryDays/);
  });
});

describe('validateMemoryDescription', () => {
  test('accepts a missing description', () => {
    expect(() => validateMemoryDescription(undefined, 'Memory "m"')).not.toThrow();
  });
  test('rejects an empty or oversized description', () => {
    expect(() => validateMemoryDescription('', 'Memory "m"')).toThrow(/between 1 and 4096/);
    expect(() => validateMemoryDescription('x'.repeat(4097), 'Memory "m"')).toThrow(/between 1 and 4096/);
  });
});

describe('resolveRecordExpiryDays', () => {
  test('returns the days, or undefined for never', () => {
    expect(resolveRecordExpiryDays('s', 31)).toBe(31);
    expect(resolveRecordExpiryDays('s', 'never')).toBeUndefined();
  });
  test.each([undefined, 30, 31.5, 'forever', '90'])('rejects %p', value => {
    expect(() => resolveRecordExpiryDays('s', value as number | string | undefined)).toThrow(
      /requires recordExpiryDays/,
    );
  });
});

describe('validateNamespaceTemplate', () => {
  test('accepts the normalized form with built-in variables', () => {
    expect(() =>
      validateNamespaceTemplate('c', 'namespace', '/strategy/{memoryStrategyId}/actor/{actorId}/'),
    ).not.toThrow();
  });
  test.each([undefined, ''])('rejects a missing namespace (%p)', namespace => {
    expect(() => validateNamespaceTemplate('c', 'namespace', namespace)).toThrow(/requires namespace/);
  });
  test.each(['repos/{actorId}/', '/repos/{actorId}'])('rejects %p without both slashes', namespace => {
    expect(() => validateNamespaceTemplate('c', 'namespace', namespace)).toThrow(/must start and end with '\/'/);
  });
  test('rejects unsupported variables', () => {
    expect(() => validateNamespaceTemplate('c', 'namespace', '/t/{tenant}/{actorID}/')).toThrow(
      /unsupported variable\(s\) \{tenant\}, \{actorID\}/,
    );
  });
  test('rejects characters outside the service charset', () => {
    expect(() => validateNamespaceTemplate('c', 'namespace', '/repos/a.b/')).toThrow(/may contain only/);
  });
  test('rejects an oversized namespace', () => {
    expect(() => validateNamespaceTemplate('c', 'namespace', `/${'a'.repeat(512)}/`)).toThrow(/at most 512/);
  });
});

describe('validateMemoryStrategy', () => {
  test('accepts a valid episodic strategy', () => {
    expect(() => validateMemoryStrategy('m', 'repo_episodes', episodic())).not.toThrow();
  });
  test('rejects an invalid strategy name', () => {
    expect(() => validateMemoryStrategy('m', 'repo-episodes', episodic())).toThrow(/strategy name must match/);
  });
  test('rejects an unknown type', () => {
    expect(() => validateMemoryStrategy('m', 's', semantic({ type: 'CUSTOM' as MemoryStrategyType }))).toThrow(
      /type must be one of/,
    );
  });
  test('requires {sessionId} in a summary namespace', () => {
    expect(() =>
      validateMemoryStrategy('m', 's', {
        type: MemoryStrategyType.SUMMARIZATION,
        namespace: '/s/{actorId}/',
        recordExpiryDays: 31,
      }),
    ).toThrow(/must include \{sessionId\}/);
  });
  test('requires a reflection namespace on episodic strategies', () => {
    expect(() => validateMemoryStrategy('m', 's', episodic({ reflectionNamespace: undefined }))).toThrow(
      /requires reflectionNamespace/,
    );
  });
  test('requires the reflection namespace to be a prefix of the namespace', () => {
    expect(() => validateMemoryStrategy('m', 's', episodic({ reflectionNamespace: '/lessons/{actorId}/' }))).toThrow(
      /must be a prefix of namespace/,
    );
  });
  test('rejects a reflection namespace on other strategy types', () => {
    expect(() => validateMemoryStrategy('m', 's', semantic({ reflectionNamespace: '/facts/' }))).toThrow(
      /only valid on EPISODIC/,
    );
  });
  test('requires a record expiry choice', () => {
    expect(() =>
      validateMemoryStrategy('m', 's', semantic({ recordExpiryDays: undefined as unknown as number })),
    ).toThrow(/Memory "m" strategy "s" requires recordExpiryDays/);
  });

  describe('recordSchema', () => {
    const eventField = { name: 'issue_number', type: MemoryRecordFieldType.STRING, indexed: true };
    test('accepts event-copied and inferred fields', () => {
      expect(() =>
        validateMemoryStrategy(
          'm',
          's',
          episodic({
            recordSchema: {
              fields: [eventField, { name: 'topic', type: MemoryRecordFieldType.STRINGLIST, definition: 'Topics' }],
            },
          }),
        ),
      ).not.toThrow();
    });
    test('rejects an empty schema', () => {
      expect(() => validateMemoryStrategy('m', 's', episodic({ recordSchema: { fields: [] } }))).toThrow(
        /requires 1-20 fields/,
      );
    });
    test('rejects a duplicate field', () => {
      expect(() =>
        validateMemoryStrategy('m', 's', episodic({ recordSchema: { fields: [eventField, eventField] } })),
      ).toThrow(/more than once/);
    });
    test('rejects an invalid field name and type', () => {
      expect(() =>
        validateMemoryStrategy('m', 's', episodic({ recordSchema: { fields: [{ ...eventField, name: 'a!b' }] } })),
      ).toThrow(/name must be 1-128 characters/);
      expect(() =>
        validateMemoryStrategy(
          'm',
          's',
          episodic({ recordSchema: { fields: [{ ...eventField, type: 'DATE' as MemoryRecordFieldType }] } }),
        ),
      ).toThrow(/type must be one of/);
    });
    test('requires event-copied fields to be indexed strings', () => {
      expect(() =>
        validateMemoryStrategy('m', 's', episodic({ recordSchema: { fields: [{ ...eventField, indexed: false }] } })),
      ).toThrow(/requires type STRING and indexed: true/);
    });
    test('rejects event-copied fields on summary strategies', () => {
      expect(() =>
        validateMemoryStrategy('m', 's', {
          type: MemoryStrategyType.SUMMARIZATION,
          namespace: '/s/{sessionId}/',
          recordExpiryDays: 31,
          recordSchema: { fields: [eventField] },
        }),
      ).toThrow(/SUMMARIZATION strategies cannot copy fields from events/);
    });
    test('caps event-copied fields at three per strategy', () => {
      const fields = ['a', 'b', 'c', 'd'].map(name => ({ ...eventField, name }));
      expect(() => validateMemoryStrategy('m', 's', episodic({ recordSchema: { fields } }))).toThrow(/at most 3/);
    });
    test('bounds the definition length', () => {
      expect(() =>
        validateMemoryStrategy(
          'm',
          's',
          episodic({
            recordSchema: { fields: [{ name: 't', type: MemoryRecordFieldType.STRING, definition: 'x'.repeat(1001) }] },
          }),
        ),
      ).toThrow(/definition must be 1-1000/);
    });
  });
});

describe('validateMemoryStrategies', () => {
  test('rejects two strategies of the same type, naming both', () => {
    expect(() =>
      validateMemoryStrategies('m', {
        facts: semantic({ namespace: '/a/{actorId}/' }),
        more_facts: semantic({ namespace: '/b/{actorId}/' }),
      }),
    ).toThrow(
      /Memory "m": strategies "facts" and "more_facts" are both SEMANTIC; a memory takes one strategy of each type/,
    );
  });
  test('requires the same record expiry within a retention group', () => {
    expect(() =>
      validateMemoryStrategies('m', {
        facts: semantic({ recordExpiryDays: 90 }),
        prefs: { type: MemoryStrategyType.USER_PREFERENCE, namespace: '/p/', recordExpiryDays: 60 },
      }),
    ).toThrow(/SEMANTIC and USER_PREFERENCE strategies must use the same recordExpiryDays/);
    expect(() =>
      validateMemoryStrategies('m', {
        summaries: { type: MemoryStrategyType.SUMMARIZATION, namespace: '/s/{sessionId}/', recordExpiryDays: 90 },
        episodes: episodic({ recordExpiryDays: 60 }),
      }),
    ).toThrow(/SUMMARIZATION and EPISODIC strategies must use the same recordExpiryDays/);
  });
  test('allows different record expiries across retention groups and with never', () => {
    expect(() =>
      validateMemoryStrategies('m', {
        facts: semantic({ recordExpiryDays: 90 }),
        prefs: { type: MemoryStrategyType.USER_PREFERENCE, namespace: '/p/', recordExpiryDays: 'never' },
        episodes: episodic({ recordExpiryDays: 31 }),
      }),
    ).not.toThrow();
  });
  test('rejects one indexed key with two types', () => {
    expect(() =>
      validateMemoryStrategies('m', {
        a: semantic({ recordSchema: { fields: [{ name: 'k', type: MemoryRecordFieldType.STRING, indexed: true }] } }),
        b: episodic({
          recordSchema: { fields: [{ name: 'k', type: MemoryRecordFieldType.NUMBER, indexed: true, definition: 'd' }] },
        }),
      }),
    ).toThrow(/indexes field "k" as both STRING and NUMBER/);
  });
  test('caps indexed keys at ten per memory', () => {
    const fields = Array.from({ length: 11 }, (_, i) => ({
      name: `k${i}`,
      type: MemoryRecordFieldType.STRING,
      indexed: true,
      definition: 'd',
    }));
    expect(() => validateMemoryStrategies('m', { a: semantic({ recordSchema: { fields } }) })).toThrow(/at most 10/);
  });
});

describe('buildMemoryStrategy', () => {
  test('renders an episodic reflection namespace', () => {
    expect(buildMemoryStrategy('episodes', episodic())).toEqual({
      episodicMemoryStrategy: expect.objectContaining({
        reflectionConfiguration: { namespaceTemplates: ['/repos/{actorId}/'] },
      }),
    });
  });
  test('rejects an episodic strategy without a reflection namespace rather than rendering an empty one', () => {
    expect(() => buildMemoryStrategy('episodes', episodic({ reflectionNamespace: undefined }))).toThrow(
      /Strategy "episodes" is EPISODIC and requires reflectionNamespace/,
    );
  });
  test('renders no reflection configuration for other types', () => {
    expect(buildMemoryStrategy('facts', semantic())).toEqual({
      semanticMemoryStrategy: expect.not.objectContaining({ reflectionConfiguration: expect.anything() }),
    });
  });
});
