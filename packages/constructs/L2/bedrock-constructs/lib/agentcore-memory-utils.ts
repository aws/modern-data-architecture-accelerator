/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { CfnMemory } from 'aws-cdk-lib/aws-bedrockagentcore';

/**
 * Maximum length of an AgentCore Memory `Name` and of a memory strategy `Name`
 * (`^[a-zA-Z][a-zA-Z0-9_]{0,47}$`).
 */
export const MAX_MEMORY_NAME_LENGTH = 48;

/** Event expiry bounds (`EventExpiryDuration`), in days. */
export const MIN_EVENT_EXPIRY_DAYS = 3;
export const MAX_EVENT_EXPIRY_DAYS = 3650;

/** Minimum long-term record expiry (`RecordExpiryDurationDays`), in days. */
export const MIN_RECORD_EXPIRY_DAYS = 31;

/** The literal a strategy's `recordExpiryDays` takes to keep its records indefinitely. */
export const RECORD_EXPIRY_NEVER = 'never';

/** Maximum memory description length. */
const MAX_MEMORY_DESCRIPTION_LENGTH = 4096;
/** Maximum namespace template length. */
const MAX_NAMESPACE_LENGTH = 512;
/** Maximum metadata `definition` length. */
const MAX_DEFINITION_LENGTH = 1000;
/** Maximum metadata schema entries per strategy. */
const MAX_RECORD_FIELDS_PER_STRATEGY = 20;
/** Maximum event-copied (STRICTLY_CONSISTENT) metadata fields per strategy. */
const MAX_EVENT_FIELDS_PER_STRATEGY = 3;
/** Maximum indexed metadata keys per memory. */
export const MAX_INDEXED_KEYS = 10;

/** The namespace variables the service substitutes. Custom variables (`NamespaceKeys`) are not supported. */
const NAMESPACE_VARIABLES: ReadonlySet<string> = new Set(['actorId', 'sessionId', 'memoryStrategyId']);

/** Strategy and metadata key name patterns, from the service model. */
const STRATEGY_NAME_PATTERN = /^[a-zA-Z]\w{0,47}$/;
const METADATA_KEY_PATTERN = /^[a-zA-Z0-9\s._:/=+@-]{1,128}$/;
/** A namespace template's literal segments: the service charset, with `{variable}` placeholders between. */
const NAMESPACE_LITERAL_PATTERN = /^[a-zA-Z0-9\-_/]*$/;
const NAMESPACE_VARIABLE_PATTERN = /\{([^{}]*)\}/g;

/** Long-term memory strategy types MDAA supports. Each renders the matching built-in strategy. */
export enum MemoryStrategyType {
  /** Facts extracted from conversations. */
  SEMANTIC = 'SEMANTIC',
  /** Per-session summaries. Its namespace must include `{sessionId}`. */
  SUMMARIZATION = 'SUMMARIZATION',
  /** User preferences extracted from conversations. */
  USER_PREFERENCE = 'USER_PREFERENCE',
  /** Episodes of interaction, plus reflections across episodes. Requires `reflectionNamespace`. */
  EPISODIC = 'EPISODIC',
}

/** Value types of a memory record metadata field. */
export enum MemoryRecordFieldType {
  STRING = 'STRING',
  STRINGLIST = 'STRINGLIST',
  NUMBER = 'NUMBER',
}

/**
 * One metadata field on the records a strategy produces.
 *
 * Use cases: source provenance on extracted records, filtering retrieval by an attribute
 *
 * AWS: AWS::BedrockAgentCore::Memory MetadataSchemaEntry (+ IndexedKey when indexed)
 *
 * Validation: see each property
 */
export interface MemoryRecordFieldProperty {
  /**
   * Metadata key.
   *
   * Use cases: naming the attribute, e.g. issue_number
   *
   * AWS: MetadataSchemaEntry Key / IndexedKey Key
   *
   * Validation: Required; 1-128 characters of [a-zA-Z0-9 ._:/=+@-]; unique within the strategy
   * @pattern ^[a-zA-Z0-9\s._:/=+@-]{1,128}$
   **/
  readonly name: string;
  /**
   * Value type.
   *
   * Use cases: string attributes, tag lists, numeric attributes
   *
   * AWS: MetadataSchemaEntry Type / IndexedKey Type
   *
   * Validation: Required; STRING | STRINGLIST | NUMBER; must be STRING when the value is copied from events
   **/
  readonly type: MemoryRecordFieldType;
  /**
   * Whether retrieval can filter on this field. An indexed key cannot be removed from a memory once
   * added.
   *
   * Use cases: filtering RetrieveMemoryRecords / ListMemoryRecords by the field
   *
   * AWS: AWS::BedrockAgentCore::Memory IndexedKeys
   *
   * Validation: Optional; Boolean; required true when the value is copied from events; at most 10 indexed keys per memory
   * @default false
   **/
  readonly indexed?: boolean;
  /**
   * What the field means. When set, the model infers the value from the conversation
   * (`LLM_INFERRED`). When omitted, the value is copied verbatim from the `CreateEvent` metadata of
   * the same key (`STRICTLY_CONSISTENT`), and events with different values are never extracted or
   * consolidated together.
   *
   * Use cases: model-inferred attributes such as topic; omit for exact values the caller knows, such as an issue number
   *
   * AWS: MetadataSchemaEntry ExtractionType + ExtractionConfig.LlmExtractionConfig.Definition
   *
   * Validation: Optional; String; 1-1000 characters; omitted fields need type STRING and indexed true, at most 3 per strategy, and are not supported on SUMMARIZATION
   **/
  readonly definition?: string;
}

/**
 * Metadata schema for the records a strategy produces.
 *
 * Use cases: source provenance on extracted records (SRA-AI "retain source provenance"), metadata filters
 *
 * AWS: AWS::BedrockAgentCore::Memory MemoryRecordSchema
 *
 * Validation: 1-20 fields
 */
export interface MemoryRecordSchemaProperty {
  /**
   * Fields on the records this strategy produces.
   *
   * Use cases: provenance, filtering
   *
   * AWS: MemoryRecordSchema MetadataSchema
   *
   * Validation: Required; 1-20 MemoryRecordFieldProperty entries
   **/
  readonly fields: MemoryRecordFieldProperty[];
}

/**
 * A long-term memory strategy: what the service extracts from short-term events, where the records
 * go, and how long they are kept.
 *
 * Use cases: facts, preferences, session summaries, episodes and reflections
 *
 * AWS: AWS::BedrockAgentCore::Memory MemoryStrategy
 *
 * Validation: see each property; strategies of the same retention group must agree on recordExpiryDays
 */
export interface MemoryStrategyProps {
  /**
   * Strategy type.
   *
   * Use cases: choosing what the service extracts
   *
   * AWS: MemoryStrategy *MemoryStrategy member
   *
   * Validation: Required; SEMANTIC | SUMMARIZATION | USER_PREFERENCE | EPISODIC
   **/
  readonly type: MemoryStrategyType;
  /**
   * Description of the strategy.
   *
   * Use cases: documentation
   *
   * AWS: *MemoryStrategy Description
   *
   * Validation: Optional; String; 1-4096 characters
   **/
  readonly description?: string;
  /**
   * Namespace template the strategy writes records under. The namespace is the isolation boundary
   * between actors, and the service fills `{actorId}` and `{sessionId}` from whatever the caller
   * passes to `CreateEvent`; nothing checks them against an authenticated identity.
   *
   * Use cases: one namespace per user, tenant, repository or session
   *
   * AWS: *MemoryStrategy NamespaceTemplates (one entry)
   *
   * Validation: Required; starts and ends with '/'; at most 512 characters of [a-zA-Z0-9-_/] plus {actorId}, {sessionId}, {memoryStrategyId}; SUMMARIZATION must include {sessionId}
   * @pattern ^/(([a-zA-Z0-9_/-]|\{(actorId|sessionId|memoryStrategyId)\})+/)?$
   * @maxLength 512
   **/
  readonly namespace: string;
  /**
   * Namespace template the EPISODIC strategy writes reflections under. Reflections at a level above
   * `{actorId}` combine episodes of different actors.
   *
   * Use cases: lessons per actor across sessions
   *
   * AWS: EpisodicMemoryStrategy ReflectionConfiguration.NamespaceTemplates
   *
   * Validation: Required for EPISODIC, not allowed otherwise; same format as namespace, and a prefix of it
   * @pattern ^/(([a-zA-Z0-9_/-]|\{(actorId|sessionId|memoryStrategyId)\})+/)?$
   * @maxLength 512
   **/
  readonly reflectionNamespace?: string;
  /**
   * Days a long-term record is kept after it is created, or `never`. There is no default: the
   * service's own default is to keep records forever, so that choice has to be written out. A
   * change applies only to records created after it.
   *
   * Use cases: retention limits for extracted personal data, keeping curated lessons
   *
   * AWS: *MemoryStrategy RecordExpirySpecification.RecordExpiryDurationDays
   *
   * Validation: Required; integer >= 31, or 'never'; SEMANTIC and USER_PREFERENCE strategies must agree, as must SUMMARIZATION and EPISODIC
   * @minimum 31
   * @pattern ^never$
   **/
  readonly recordExpiryDays: number | string;
  /**
   * Metadata on the records this strategy produces.
   *
   * Use cases: source provenance, metadata filters
   *
   * AWS: *MemoryStrategy MemoryRecordSchema (+ memory IndexedKeys)
   *
   * Validation: Optional; MemoryRecordSchemaProperty
   **/
  readonly recordSchema?: MemoryRecordSchemaProperty;
}

/**
 * Map of strategy name to {@link MemoryStrategyProps}. The key is the strategy `Name`, used as given.
 */
export interface NamedMemoryStrategyProps {
  /** @jsii ignore */
  [strategyName: string]: MemoryStrategyProps;
}

/** The CloudFormation strategy member each type renders as. */
const STRATEGY_MEMBERS: Record<MemoryStrategyType, string> = {
  [MemoryStrategyType.SEMANTIC]: 'SemanticMemoryStrategy',
  [MemoryStrategyType.SUMMARIZATION]: 'SummaryMemoryStrategy',
  [MemoryStrategyType.USER_PREFERENCE]: 'UserPreferenceMemoryStrategy',
  [MemoryStrategyType.EPISODIC]: 'EpisodicMemoryStrategy',
};

/** Strategy types whose `recordExpiryDays` the service requires to agree. */
const RETENTION_GROUPS: ReadonlySet<MemoryStrategyType>[] = [
  new Set([MemoryStrategyType.SEMANTIC, MemoryStrategyType.USER_PREFERENCE]),
  new Set([MemoryStrategyType.SUMMARIZATION, MemoryStrategyType.EPISODIC]),
];

const STRATEGY_TYPES: ReadonlySet<string> = new Set(Object.values(MemoryStrategyType));
const RECORD_FIELD_TYPES: ReadonlySet<string> = new Set(Object.values(MemoryRecordFieldType));

/**
 * Sanitizes an MDAA-generated name to the AgentCore Memory `Name` charset
 * (`^[a-zA-Z][a-zA-Z0-9_]{0,47}$`): every other character becomes `_`. The length cap is applied by
 * the naming service before this call.
 *
 * @throws Error if the result does not start with a letter
 */
export function sanitizeMemoryName(name: string): string {
  const sanitized = name.replace(/\W/g, '_');
  if (!/^[a-zA-Z]/.test(sanitized)) {
    throw new Error(
      `Unable to derive a valid Bedrock AgentCore Memory name from "${name}". The name must start with a letter ` +
        'and match ^[a-zA-Z][a-zA-Z0-9_]{0,47}$.',
    );
  }
  return sanitized;
}

/**
 * Validates the memory description length (1-4096). A missing value skips the check.
 *
 * @throws Error if a present description is out of range
 */
export function validateMemoryDescription(description: string | undefined, context: string): void {
  if (description == null) {
    return;
  }
  if (description.length < 1 || description.length > MAX_MEMORY_DESCRIPTION_LENGTH) {
    throw new Error(
      `${context} description must be between 1 and ${MAX_MEMORY_DESCRIPTION_LENGTH} characters; received ${description.length}.`,
    );
  }
}

/**
 * Validates `eventExpiryDays`: a required integer, 3-3650.
 *
 * @throws Error naming the memory when the value is missing or out of range
 */
export function validateEventExpiryDays(memoryName: string, eventExpiryDays: number | undefined): void {
  if (
    eventExpiryDays == null ||
    !Number.isInteger(eventExpiryDays) ||
    eventExpiryDays < MIN_EVENT_EXPIRY_DAYS ||
    eventExpiryDays > MAX_EVENT_EXPIRY_DAYS
  ) {
    throw new Error(
      `Memory "${memoryName}" requires eventExpiryDays, an integer from ${MIN_EVENT_EXPIRY_DAYS} to ` +
        `${MAX_EVENT_EXPIRY_DAYS}; received ${eventExpiryDays}.`,
    );
  }
}

/**
 * Resolves a strategy's `recordExpiryDays` to the days to render, or `undefined` for `never`.
 *
 * @throws Error when the value is missing, below 31, not an integer, or a string other than 'never'
 */
export function resolveRecordExpiryDays(
  context: string,
  recordExpiryDays: number | string | undefined,
): number | undefined {
  if (recordExpiryDays === RECORD_EXPIRY_NEVER) {
    return undefined;
  }
  if (
    typeof recordExpiryDays === 'number' &&
    Number.isInteger(recordExpiryDays) &&
    recordExpiryDays >= MIN_RECORD_EXPIRY_DAYS
  ) {
    return recordExpiryDays;
  }
  throw new Error(
    `${context} requires recordExpiryDays: an integer >= ${MIN_RECORD_EXPIRY_DAYS}, or '${RECORD_EXPIRY_NEVER}' to keep ` +
      `records indefinitely; received ${JSON.stringify(recordExpiryDays)}.`,
  );
}

/** Renders namespace variable names as `{name}`, comma-separated, for error messages. */
function formatVariables(variables: Iterable<string>): string {
  return Array.from(variables, variable => '{' + variable + '}').join(', ');
}

/**
 * Validates a namespace template: starts and ends with `/`, at most 512 characters, the service
 * charset between `{variable}` placeholders, and only the built-in variables.
 *
 * @throws Error naming the field and the offending value
 */
export function validateNamespaceTemplate(
  context: string,
  field: string,
  namespace: string | undefined,
): asserts namespace is string {
  if (namespace == null || namespace.length === 0) {
    throw new Error(`${context} requires ${field}.`);
  }
  if (!namespace.startsWith('/') || !namespace.endsWith('/')) {
    throw new Error(
      `${context} ${field} "${namespace}" must start and end with '/'. AgentCore Memory stores namespaces in that ` +
        'normalized form, and IAM namespace conditions match only that form.',
    );
  }
  if (namespace.length > MAX_NAMESPACE_LENGTH) {
    throw new Error(
      `${context} ${field} must be at most ${MAX_NAMESPACE_LENGTH} characters; received ${namespace.length}.`,
    );
  }
  const variables = Array.from(namespace.matchAll(NAMESPACE_VARIABLE_PATTERN), match => match[1]);
  const unknown = variables.filter(variable => !NAMESPACE_VARIABLES.has(variable));
  if (unknown.length > 0) {
    throw new Error(
      `${context} ${field} "${namespace}" uses unsupported variable(s) ${formatVariables(unknown)}; ` +
        `supported: ${formatVariables(NAMESPACE_VARIABLES)}.`,
    );
  }
  if (!NAMESPACE_LITERAL_PATTERN.test(namespace.replace(NAMESPACE_VARIABLE_PATTERN, ''))) {
    throw new Error(
      `${context} ${field} "${namespace}" may contain only letters, digits, '-', '_', '/' and {variable} placeholders.`,
    );
  }
}

/**
 * Validates one strategy's name, namespaces, record expiry and record schema.
 *
 * @throws Error naming the memory, the strategy and the offending field
 */
export function validateMemoryStrategy(memoryName: string, strategyName: string, strategy: MemoryStrategyProps): void {
  const context = `Memory "${memoryName}" strategy "${strategyName}"`;
  if (!STRATEGY_NAME_PATTERN.test(strategyName)) {
    throw new Error(`${context}: the strategy name must match ^[a-zA-Z][a-zA-Z0-9_]{0,47}$.`);
  }
  if (!STRATEGY_TYPES.has(strategy.type)) {
    throw new Error(`${context} type must be one of ${[...STRATEGY_TYPES].join(', ')}; received "${strategy.type}".`);
  }
  validateMemoryDescription(strategy.description, context);
  validateNamespaceTemplate(context, 'namespace', strategy.namespace);
  if (strategy.type === MemoryStrategyType.SUMMARIZATION && !strategy.namespace.includes('{sessionId}')) {
    throw new Error(
      `${context} is SUMMARIZATION, whose namespace must include {sessionId}: summaries are per session.`,
    );
  }
  validateReflectionNamespace(context, strategy);
  resolveRecordExpiryDays(context, strategy.recordExpiryDays);
  validateRecordSchema(context, strategy);
}

function validateReflectionNamespace(context: string, strategy: MemoryStrategyProps): void {
  if (strategy.type !== MemoryStrategyType.EPISODIC) {
    if (strategy.reflectionNamespace != null) {
      throw new Error(`${context}: reflectionNamespace is only valid on EPISODIC strategies.`);
    }
    return;
  }
  validateNamespaceTemplate(context, 'reflectionNamespace', strategy.reflectionNamespace);
  if (!strategy.namespace.startsWith(strategy.reflectionNamespace)) {
    throw new Error(
      `${context} reflectionNamespace "${strategy.reflectionNamespace}" must be a prefix of namespace ` +
        `"${strategy.namespace}": reflections can be less nested than episodes, never elsewhere.`,
    );
  }
}

function validateRecordSchema(context: string, strategy: MemoryStrategyProps): void {
  const fields = strategy.recordSchema?.fields;
  if (strategy.recordSchema == null) {
    return;
  }
  if (fields == null || fields.length === 0 || fields.length > MAX_RECORD_FIELDS_PER_STRATEGY) {
    throw new Error(`${context} recordSchema requires 1-${MAX_RECORD_FIELDS_PER_STRATEGY} fields.`);
  }
  const names = new Set<string>();
  fields.forEach(field => {
    validateRecordField(`${context} recordSchema field "${field.name}"`, strategy.type, field);
    if (names.has(field.name)) {
      throw new Error(`${context} recordSchema declares field "${field.name}" more than once.`);
    }
    names.add(field.name);
  });
  const eventFields = fields.filter(field => field.definition == null);
  if (eventFields.length > MAX_EVENT_FIELDS_PER_STRATEGY) {
    throw new Error(
      `${context} recordSchema copies ${eventFields.length} fields from events (no definition); at most ` +
        `${MAX_EVENT_FIELDS_PER_STRATEGY} are allowed per strategy.`,
    );
  }
}

function validateRecordField(
  context: string,
  strategyType: MemoryStrategyType,
  field: MemoryRecordFieldProperty,
): void {
  if (field.name == null || !METADATA_KEY_PATTERN.test(field.name)) {
    throw new Error(`${context}: name must be 1-128 characters of [a-zA-Z0-9 ._:/=+@-].`);
  }
  if (!RECORD_FIELD_TYPES.has(field.type)) {
    throw new Error(`${context}: type must be one of ${[...RECORD_FIELD_TYPES].join(', ')}; received "${field.type}".`);
  }
  if (field.definition != null) {
    if (field.definition.length < 1 || field.definition.length > MAX_DEFINITION_LENGTH) {
      throw new Error(`${context}: definition must be 1-${MAX_DEFINITION_LENGTH} characters.`);
    }
    return;
  }
  // No definition: the value is copied from event metadata (STRICTLY_CONSISTENT).
  if (strategyType === MemoryStrategyType.SUMMARIZATION) {
    throw new Error(`${context}: SUMMARIZATION strategies cannot copy fields from events; add a definition.`);
  }
  if (field.type !== MemoryRecordFieldType.STRING || field.indexed !== true) {
    throw new Error(
      `${context} has no definition, so its value is copied from event metadata, which requires type STRING and ` +
        'indexed: true.',
    );
  }
}

/**
 * Validates the rules that span strategies: one strategy per built-in type, record expiry agreement
 * within each retention group, and the memory's indexed keys (consistent types, at most 10).
 *
 * @throws Error naming the memory and the conflicting strategies or keys
 */
export function validateMemoryStrategies(memoryName: string, strategies: NamedMemoryStrategyProps): void {
  const entries = Object.entries(strategies);
  entries.forEach(([strategyName, strategy]) => validateMemoryStrategy(memoryName, strategyName, strategy));

  // CreateMemory accepts one strategy of each built-in type; a second one fails only at deploy.
  const strategyByType = new Map<MemoryStrategyType, string>();
  entries.forEach(([strategyName, strategy]) => {
    const other = strategyByType.get(strategy.type);
    if (other !== undefined) {
      throw new Error(
        `Memory "${memoryName}": strategies "${other}" and "${strategyName}" are both ${strategy.type}; a memory ` +
          'takes one strategy of each type.',
      );
    }
    strategyByType.set(strategy.type, strategyName);
  });

  RETENTION_GROUPS.forEach(group => {
    const expiries = entries
      .filter(([, strategy]) => group.has(strategy.type))
      .map(([strategyName, strategy]) => ({
        strategyName,
        days: resolveRecordExpiryDays(strategyName, strategy.recordExpiryDays),
      }))
      .filter((entry): entry is { strategyName: string; days: number } => entry.days !== undefined);
    const distinct = new Set(expiries.map(entry => entry.days));
    if (distinct.size > 1) {
      throw new Error(
        `Memory "${memoryName}": ${[...group].join(' and ')} strategies must use the same recordExpiryDays; ` +
          `received ${expiries.map(entry => entry.strategyName + '=' + entry.days).join(', ')}.`,
      );
    }
  });

  buildIndexedKeys(memoryName, strategies);
}

/**
 * Builds the memory's `IndexedKeys` from every strategy field marked `indexed`, deduplicated by name.
 *
 * @throws Error when one key is indexed with two types, or more than 10 keys are indexed
 */
export function buildIndexedKeys(
  memoryName: string,
  strategies: NamedMemoryStrategyProps,
): CfnMemory.IndexedKeyProperty[] | undefined {
  const keys = new Map<string, string>();
  Object.values(strategies)
    .flatMap(strategy => strategy.recordSchema?.fields ?? [])
    .filter(field => field.indexed === true)
    .forEach(field => {
      const existing = keys.get(field.name);
      if (existing !== undefined && existing !== field.type) {
        throw new Error(
          `Memory "${memoryName}" indexes field "${field.name}" as both ${existing} and ${field.type}; an indexed key has one type.`,
        );
      }
      keys.set(field.name, field.type);
    });
  if (keys.size > MAX_INDEXED_KEYS) {
    throw new Error(`Memory "${memoryName}" indexes ${keys.size} fields; at most ${MAX_INDEXED_KEYS} are allowed.`);
  }
  return keys.size > 0 ? Array.from(keys, ([key, type]) => ({ key, type })) : undefined;
}

function buildRecordSchema(strategy: MemoryStrategyProps): CfnMemory.MemoryRecordSchemaProperty | undefined {
  const fields = strategy.recordSchema?.fields;
  if (fields == null) {
    return undefined;
  }
  return {
    metadataSchema: fields.map(field =>
      field.definition == null
        ? { key: field.name, type: field.type, extractionType: 'STRICTLY_CONSISTENT' }
        : {
            key: field.name,
            type: field.type,
            extractionType: 'LLM_INFERRED',
            extractionConfig: { llmExtractionConfig: { definition: field.definition } },
          },
    ),
  };
}

/**
 * Builds one strategy's `MemoryStrategy` entry: the built-in member of its type. Record expiry is not
 * part of the vendored L1 type; {@link recordExpiryPropertyOverrides} renders it.
 */
export function buildMemoryStrategy(
  strategyName: string,
  strategy: MemoryStrategyProps,
): CfnMemory.MemoryStrategyProperty {
  const common = {
    name: strategyName,
    description: strategy.description,
    namespaceTemplates: [strategy.namespace],
    memoryRecordSchema: buildRecordSchema(strategy),
  };
  const member = STRATEGY_MEMBERS[strategy.type];
  const memberKey = member.charAt(0).toLowerCase() + member.slice(1);
  return { [memberKey]: { ...common, ...buildReflectionConfiguration(strategyName, strategy) } };
}

/**
 * The reflection configuration of an EPISODIC strategy; nothing for the other types.
 *
 * @throws Error for an EPISODIC strategy without a reflectionNamespace
 */
function buildReflectionConfiguration(
  strategyName: string,
  strategy: MemoryStrategyProps,
): { reflectionConfiguration?: CfnMemory.EpisodicReflectionConfigurationInputProperty } {
  if (strategy.type !== MemoryStrategyType.EPISODIC) {
    return {};
  }
  if (strategy.reflectionNamespace == null) {
    throw new Error(`Strategy "${strategyName}" is EPISODIC and requires reflectionNamespace.`);
  }
  return { reflectionConfiguration: { namespaceTemplates: [strategy.reflectionNamespace] } };
}

/**
 * The CloudFormation property overrides that set each strategy's record expiry, keyed by property
 * path. The vendored `CfnMemory` type predates `RecordExpirySpecification`, which the resource
 * accepts on every strategy member. Strategies set to `never` render none, which is the service
 * default.
 */
export function recordExpiryPropertyOverrides(strategies: NamedMemoryStrategyProps): { [path: string]: number } {
  return Object.fromEntries(
    Object.entries(strategies).flatMap(([strategyName, strategy], index) => {
      const days = resolveRecordExpiryDays(strategyName, strategy.recordExpiryDays);
      if (days === undefined) {
        return [];
      }
      const member = STRATEGY_MEMBERS[strategy.type];
      return [[`MemoryStrategies.${index}.${member}.RecordExpirySpecification.RecordExpiryDurationDays`, days]];
    }),
  );
}
