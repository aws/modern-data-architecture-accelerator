/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Maximum length of an `AWS::BedrockAgentCore::PolicyEngine` `Name`.
 */
export const MAX_POLICY_ENGINE_NAME_LENGTH = 48;

/**
 * Maximum length of an `AWS::BedrockAgentCore::Policy` `Name`.
 */
export const MAX_POLICY_NAME_LENGTH = 48;

/**
 * Sanitizes a name to the AgentCore Policy/PolicyEngine `Name` charset: letters, digits, and
 * underscores only, starting with a letter (`^[A-Za-z][A-Za-z0-9_]*$`). This is a *different*
 * charset from the Gateway/GatewayTarget `Name` pattern (`sanitizeGatewayName` in
 * `agentcore-gateway-utils.ts`, which allows hyphens but no underscores, and allows a leading
 * digit) - the two must not be shared. MDAA's naming service hyphen-delimits its generated names
 * (e.g. `org-env-domain-module-resource`), so every hyphen here becomes an underscore.
 *
 * @throws Error if no valid name (starting with a letter) remains after sanitizing
 */
export function sanitizePolicyName(name: string, resourceKind: string): string {
  const sanitized = name.replace(/\W/g, '_');

  if (!/^[A-Za-z]/.test(sanitized)) {
    throw new Error(
      `Unable to derive a valid Bedrock AgentCore ${resourceKind} name from "${name}". The name must start ` +
        'with a letter and match the AgentCore Policy name charset ^[A-Za-z][A-Za-z0-9_]*$ once sanitized ' +
        '(MDAA maps every non-alphanumeric character, including the hyphens most MDAA-generated names use, ' +
        'to an underscore) - ensure the org/env/domain/module/resource name starts with a letter.',
    );
  }

  return sanitized;
}

/**
 * Min/max length of a Policy/PolicyEngine `Description` - both `AWS::BedrockAgentCore::Policy`
 * and `::PolicyEngine` document Minimum 1, Maximum 4096. No character-set restriction. This is a
 * *different* range from the Gateway/GatewayTarget `Description` (1-200, in
 * `agentcore-gateway-utils.ts`) - the two must not be shared.
 */
const MIN_POLICY_DESCRIPTION_LENGTH = 1;
const MAX_POLICY_DESCRIPTION_LENGTH = 4096;

/**
 * Validates a Policy/PolicyEngine `Description` length ({@link MIN_POLICY_DESCRIPTION_LENGTH}-
 * {@link MAX_POLICY_DESCRIPTION_LENGTH}). A missing value (undefined, or null from a YAML/jsii
 * caller) means "no description" and skips the check. `resourceContext` is prefixed to the error
 * (e.g. `Policy "allow-read-tools"`); omit for the policy engine itself.
 *
 * @throws Error if a present description is out of range
 */
export function validatePolicyDescription(description?: string, resourceContext?: string): void {
  if (description == null) {
    return;
  }
  if (description.length < MIN_POLICY_DESCRIPTION_LENGTH || description.length > MAX_POLICY_DESCRIPTION_LENGTH) {
    const prefix = resourceContext ? `${resourceContext} ` : '';
    throw new Error(
      `${prefix}description must be between ${MIN_POLICY_DESCRIPTION_LENGTH} and ` +
        `${MAX_POLICY_DESCRIPTION_LENGTH} characters; received ${description.length}.`,
    );
  }
}

/**
 * Enforcement mode for a Policy. There is deliberately no default exported here and no default
 * applied in `MdaaAgentcorePolicy` - AWS's own CFN default for `Policy.EnforcementMode` is
 * `ACTIVE`, and MDAA overrides that default-permissive behavior by making the field required: a
 * config author must choose, rather than silently inherit enforcement.
 */
export enum PolicyEnforcementMode {
  /** The policy is evaluated and its decision is enforced by the policy engine. */
  ACTIVE = 'ACTIVE',
  /**
   * The policy is evaluated but its decision is observed only, not enforced. The documented
   * starting point for every new policy - validate against real traffic before promoting to
   * {@link ACTIVE}.
   */
  LOG_ONLY = 'LOG_ONLY',
}

/**
 * Validation mode for a Policy: how Cedar analyzer findings against this policy are handled. This
 * is evaluated by the AgentCore service's `CreatePolicy`/`UpdatePolicy` call at deploy time - this
 * construct does not run the Cedar analyzer itself, it only passes the setting through. When unset,
 * AWS applies `FAIL_ON_ANY_FINDINGS`. The Cedar schema checks run under every mode.
 */
export enum PolicyValidationMode {
  /**
   * Fail the deploy-time CreatePolicy/UpdatePolicy call if the schema checks or the Cedar
   * analyzer's semantic analysis find any issue with this policy (AWS's default when unset, and
   * what flags a `permit` with an unconstrained `principal` as overly permissive). The only value
   * `MdaaAgentcorePolicy` accepts for an
   * {@link PolicyEnforcementMode.ACTIVE} policy - see the check in {@link validatePolicyModes}.
   */
  FAIL_ON_ANY_FINDINGS = 'FAIL_ON_ANY_FINDINGS',
  /**
   * Skip the analyzer's semantic analysis (overly permissive / overly restrictive findings). The
   * Cedar schema checks still run and still reject an invalid policy. Rejected for an
   * {@link PolicyEnforcementMode.ACTIVE} policy - see the check in {@link validatePolicyModes}.
   */
  IGNORE_ALL_FINDINGS = 'IGNORE_ALL_FINDINGS',
}

/** The enforcement modes MDAA accepts (see {@link PolicyEnforcementMode}). */
export const ALLOWED_POLICY_ENFORCEMENT_MODES = Object.values(PolicyEnforcementMode);
/** The validation modes MDAA accepts (see {@link PolicyValidationMode}). */
export const ALLOWED_POLICY_VALIDATION_MODES = Object.values(PolicyValidationMode);

/**
 * Validates a Policy's `enforcementMode`/`validationMode` pair: both must be one of the allowed
 * enum values, and an `ACTIVE` policy must set `validationMode: FAIL_ON_ANY_FINDINGS` explicitly
 * (an unset or `IGNORE_ALL_FINDINGS` validationMode is rejected). An unset value would get AWS's
 * `FAIL_ON_ANY_FINDINGS` anyway; MDAA requires it stated so the analyzer check is visible in
 * config, and rejects `IGNORE_ALL_FINDINGS` so an already-enforcing policy cannot skip the
 * semantic analysis (unsatisfiable, overly permissive, overly restrictive) that runs before it
 * takes effect. `resourceContext` is prefixed to each error (e.g. `Policy "allow-read-tools"`).
 *
 * @throws Error if either mode is invalid, or if `enforcementMode: ACTIVE` without
 * `validationMode: FAIL_ON_ANY_FINDINGS`
 */
export function validatePolicyModes(
  resourceContext: string,
  enforcementMode: PolicyEnforcementMode,
  validationMode?: PolicyValidationMode,
): void {
  if (!ALLOWED_POLICY_ENFORCEMENT_MODES.includes(enforcementMode)) {
    throw new Error(
      `${resourceContext} enforcementMode must be one of ${ALLOWED_POLICY_ENFORCEMENT_MODES.join(', ')}; ` +
        `received "${enforcementMode}". This field is required with no default - MDAA never silently ` +
        'enforces a policy (AWS defaults an unset enforcementMode to ACTIVE; MDAA does not).',
    );
  }
  if (validationMode != null && !ALLOWED_POLICY_VALIDATION_MODES.includes(validationMode)) {
    throw new Error(
      `${resourceContext} validationMode must be one of ${ALLOWED_POLICY_VALIDATION_MODES.join(', ')}; ` +
        `received "${validationMode}".`,
    );
  }
  if (
    enforcementMode === PolicyEnforcementMode.ACTIVE &&
    validationMode !== PolicyValidationMode.FAIL_ON_ANY_FINDINGS
  ) {
    throw new Error(
      `${resourceContext} has enforcementMode ACTIVE but validationMode is "${validationMode ?? 'unset'}". ` +
        'MDAA requires validationMode: FAIL_ON_ANY_FINDINGS on every ACTIVE policy - an already-enforcing ' +
        'policy must state the Cedar analyzer check explicitly, not suppress it. Set validationMode: ' +
        'FAIL_ON_ANY_FINDINGS, or set enforcementMode to LOG_ONLY while iterating.',
    );
  }
}
