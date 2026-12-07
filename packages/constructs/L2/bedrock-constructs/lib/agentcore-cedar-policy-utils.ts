/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { readFileSync } from 'node:fs';

import { IMdaaResourceNaming, MdaaResourceType } from '@aws-mdaa/naming';
import {
  MAX_POLICY_NAME_LENGTH,
  PolicyEnforcementMode,
  PolicyValidationMode,
  sanitizePolicyName,
} from './agentcore-policy-utils';

/**
 * Configuration for a single Cedar policy.
 *
 * Use cases: tool authorization rules evaluated by the policy engine
 *
 * AWS: AWS::BedrockAgentCore::Policy
 *
 * Validation: cedarFile must resolve to a readable file; enforcementMode is required (no
 * default); ACTIVE requires validationMode: FAIL_ON_ANY_FINDINGS (see {@link MdaaAgentcorePolicy})
 */
export interface PolicyProperty {
  /**
   * Description of the policy.
   *
   * Use cases: documentation, audit trail (what this policy is supposed to do, for comparison
   * against what its Cedar statement actually enforces)
   *
   * AWS: AWS::BedrockAgentCore::Policy Description
   *
   * Validation: Optional; String; 1-4096 characters
   **/
  readonly description?: string;
  /**
   * Path to a file containing the Cedar policy statement, read verbatim at synth. Not inlined in
   * YAML, so it is reviewable/diffable in version control like any other code change. A relative
   * path (`./` or `../`) is resolved by MDAA's config loader against the config file's own
   * directory before this property is read. Authoring the statement itself is out of scope for
   * this module - see `sample_configs/policies/README.md` for a Cedar primer.
   *
   * Use cases: tool authorization logic
   *
   * AWS: AWS::BedrockAgentCore::Policy Definition.Cedar.Statement
   *
   * Validation: Required; must resolve to a readable, non-empty file
   **/
  readonly cedarFile: string;
  /**
   * Enforcement mode. Required - no default. AWS's own CloudFormation default for
   * `Policy.EnforcementMode` is `ACTIVE`; MDAA overrides that default-permissive behavior so a
   * config author must choose. `LOG_ONLY` is the documented starting point for every new policy -
   * validate against real traffic before promoting to `ACTIVE`.
   *
   * Use cases: safe rollout (LOG_ONLY -> ACTIVE), production enforcement
   *
   * AWS: AWS::BedrockAgentCore::Policy EnforcementMode
   *
   * Validation: Required; one of {@link PolicyEnforcementMode} (`ACTIVE` | `LOG_ONLY`)
   **/
  readonly enforcementMode: PolicyEnforcementMode;
  /**
   * Validation mode: how Cedar analyzer findings against this policy are handled by AgentCore's
   * `CreatePolicy`/`UpdatePolicy` call at deploy time (this construct does not run the analyzer
   * itself). `ACTIVE` requires `FAIL_ON_ANY_FINDINGS` explicitly - both `IGNORE_ALL_FINDINGS`
   * and an unset `validationMode` are rejected on an already-enforcing policy. Unset means AWS's
   * `FAIL_ON_ANY_FINDINGS` (schema checks plus semantic analysis); `IGNORE_ALL_FINDINGS` skips only
   * the semantic analysis. The explicit value is required so it is visible in config.
   *
   * Use cases: fail-fast on an unsatisfiable/overly permissive policy, iterating in LOG_ONLY
   *
   * AWS: AWS::BedrockAgentCore::Policy ValidationMode
   *
   * Validation: Optional; one of {@link PolicyValidationMode} (`FAIL_ON_ANY_FINDINGS` |
   * `IGNORE_ALL_FINDINGS`); `FAIL_ON_ANY_FINDINGS` required when `enforcementMode: ACTIVE`
   **/
  readonly validationMode?: PolicyValidationMode;
}

/**
 * Map of Cedar policies, keyed by a logical policy name. The key becomes the child construct id
 * suffix (`policy-<name>`) and the MDAA-named, sanitized `AWS::BedrockAgentCore::Policy` name.
 *
 * Use cases: registering one or more Cedar policies against the engine
 *
 * AWS: AWS::BedrockAgentCore::Policy (one per entry)
 *
 * Validation: Optional; each value is a {@link PolicyProperty}
 */
export type PoliciesMap = { [policyName: string]: PolicyProperty };

/**
 * What the Cedar `{{gateway_arn}}` and `{{target:<key>}}` tokens resolve to. Returned lazily by the
 * `resolve` callback of {@link substituteCedarTokens}, so a caller can run its own checks (for
 * example that a `gatewayReference` is configured) only when a canonical token is present.
 */
export type CedarTokenResolver = {
  /** Value substituted for `{{gateway_arn}}` - a literal ARN or a CDK token. */
  gatewayArn: string;
  /** Maps a `{{target:<key>}}` key (already trimmed, non-empty) to the deployed target name. */
  targetName: (key: string) => string;
};

/**
 * Reads a policy's Cedar statement from its `cedarFile`. A relative path is already resolved to
 * an absolute path by MDAA's config loader (any `./`/`../` string value, resolved against the
 * config file's own directory) before this is called - this just reads the file.
 *
 * @throws Error naming the policy and file path if the file cannot be read
 */
export function readCedarFile(policyName: string, cedarFile: string): string {
  try {
    return readFileSync(cedarFile, 'utf8');
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(`Policy "${policyName}" cedarFile "${cedarFile}" could not be read: ${message}`);
  }
}

/**
 * Derives the `AWS::BedrockAgentCore::Policy` `Name` for a policy key: the MDAA-named, sanitized
 * name. With `nameScope` the name is derived from `<nameScope>-<policyName>` instead, so policies
 * with the same key under different scopes (for example two gateways) get different names - AWS
 * requires a policy name to be unique within the account.
 */
export function derivePolicyName(naming: IMdaaResourceNaming, policyName: string, nameScope?: string): string {
  return sanitizePolicyName(
    naming
      .withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_POLICY)
      .resourceName(nameScope ? `${nameScope}-${policyName}` : policyName, MAX_POLICY_NAME_LENGTH),
    'Policy',
  );
}

/** A policy key and the scope (for example its gateway name) its name is derived under. */
export interface ScopedPolicyName {
  readonly policyName: string;
  readonly nameScope?: string;
}

interface PolicyNameCollision {
  readonly derived: string;
  readonly first: ScopedPolicyName;
  readonly second: ScopedPolicyName;
}

/** Returns the first pair of entries whose derived policy names (see {@link derivePolicyName}) collide. */
function findPolicyNameCollision(
  naming: IMdaaResourceNaming,
  entries: ScopedPolicyName[],
): PolicyNameCollision | undefined {
  const derivedToEntry = new Map<string, ScopedPolicyName>();
  for (const entry of entries) {
    const derived = derivePolicyName(naming, entry.policyName, entry.nameScope);
    const first = derivedToEntry.get(derived);
    if (first !== undefined) {
      return { derived, first, second: entry };
    }
    derivedToEntry.set(derived, entry);
  }
  return undefined;
}

/**
 * Throws if two policy keys resolve to the same `AWS::BedrockAgentCore::Policy` name (via
 * {@link derivePolicyName}), naming the first colliding pair - turning a deploy-time
 * `ConflictException` into a clear synth-time error.
 */
export function assertUniquePolicyNames(naming: IMdaaResourceNaming, policyNames: string[], nameScope?: string): void {
  const collision = findPolicyNameCollision(
    naming,
    policyNames.map(policyName => ({ policyName, nameScope })),
  );
  if (collision) {
    throw new Error(
      `Policy names collide: keys "${collision.first.policyName}" and "${collision.second.policyName}" both resolve to policy name "${collision.derived}". ` +
        'Policy names must be unique within the account; rename one of the policy keys.',
    );
  }
}

/**
 * Like {@link assertUniquePolicyNames}, but each entry carries its own scope, so it can check
 * policies of several gateways at once (the same derived name can arise from different
 * scope/key pairs, for example `billing`+`admin-read` and `billing-admin`+`read`).
 *
 * @throws Error naming both colliding scope/key pairs (a scope is named as a gateway)
 */
export function assertUniqueScopedPolicyNames(naming: IMdaaResourceNaming, entries: ScopedPolicyName[]): void {
  const collision = findPolicyNameCollision(naming, entries);
  if (collision) {
    const owner = (e: ScopedPolicyName) =>
      e.nameScope === undefined ? `policy "${e.policyName}"` : `gateway "${e.nameScope}" policy "${e.policyName}"`;
    throw new Error(
      `Policy names collide: ${owner(collision.first)} and ${owner(collision.second)} both resolve to policy name ` +
        `"${collision.derived}". AWS requires policy names to be unique within the account; rename one of the policy keys.`,
    );
  }
}

/**
 * Substitutes two tokens a Cedar statement cannot hardcode, so the same `cedarFile` works
 * unmodified regardless of which gateway deployment it is attached to:
 *
 * - `{{gateway_arn}}` -> `resolve().gatewayArn` verbatim.
 * - `{{target:<key>}}` -> `resolve().targetName(<key>)`, the exact sanitized target name the
 *   Gateway module assigns that target.
 *
 * A file with neither token is returned unchanged and `resolve` is not called. `resolve` is called
 * only when a canonical token is present, so a caller's own precondition checks (for example "a
 * gatewayReference is configured") run only for files that need them. Only the exact token
 * spellings above are recognized; any other `{{...}}` left in the result (a typo, an empty
 * `{{target:}}`) also fails synth, since a `forbid` policy whose entity silently fails to match
 * stops enforcing instead of failing closed.
 *
 * @throws Error naming the policy if a malformed/unrecognized `{{...}}` token is present, a
 * `{{target:<key>}}` token has an empty key, or any `{{...}}` token remains in the result after
 * substitution; plus whatever `resolve` or `targetName` throw
 */
export function substituteCedarTokens(
  policyName: string,
  cedarStatement: string,
  resolve: () => CedarTokenResolver,
): string {
  const targetTokenPattern = /\{\{target:([^{}]+)\}\}/g;
  const anyTokenPattern = /\{\{[^{}]*\}\}/;
  const usesGatewayArnToken = cedarStatement.includes('{{gateway_arn}}');
  const usesTargetToken = targetTokenPattern.test(cedarStatement);

  if (!usesGatewayArnToken && !usesTargetToken) {
    // No canonical token matched, but a malformed near-miss (e.g. a typo'd {{gateway_ARN}} or a
    // token with extra whitespace) is still token-shaped text that would otherwise deploy
    // unchanged - fail synth rather than silently ship it.
    const unrecognizedToken = anyTokenPattern.exec(cedarStatement);
    if (unrecognizedToken) {
      throw new Error(
        `Policy "${policyName}" cedarFile contains an unrecognized token "${unrecognizedToken[0]}". ` +
          'Only {{gateway_arn}} and {{target:<key>}} are recognized - check for a typo.',
      );
    }
    return cedarStatement;
  }

  const resolver = resolve();
  const substituted = cedarStatement
    .split('{{gateway_arn}}')
    .join(resolver.gatewayArn)
    .replace(targetTokenPattern, (_match, targetKey: string) => {
      const trimmedKey = targetKey.trim();
      if (!trimmedKey) {
        throw new Error(`Policy "${policyName}" cedarFile has a {{target:<key>}} token with an empty key.`);
      }
      return resolver.targetName(trimmedKey);
    });

  const leftoverToken = anyTokenPattern.exec(substituted);
  if (leftoverToken) {
    throw new Error(
      `Policy "${policyName}" cedarFile still contains an unsubstituted token "${leftoverToken[0]}" after ` +
        'token substitution. Only {{gateway_arn}} and {{target:<key>}} are recognized - check for a typo.',
    );
  }
  return substituted;
}
