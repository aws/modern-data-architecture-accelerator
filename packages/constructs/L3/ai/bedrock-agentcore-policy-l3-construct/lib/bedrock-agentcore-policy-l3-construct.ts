/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  assertUniquePolicyNames,
  CedarTokenResolver,
  deriveGatewayTargetName,
  MdaaAgentcorePolicy,
  MdaaAgentcorePolicyEngine,
  PoliciesMap,
  readCedarFile,
  substituteCedarTokens,
} from '@aws-mdaa/bedrock-constructs';
import { MdaaParamAndOutput } from '@aws-mdaa/construct';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { aws_kms as kms, Token } from 'aws-cdk-lib';
import { IKey } from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

export {
  MdaaAgentcorePolicy,
  MdaaAgentcorePolicyEngine,
  PoliciesMap,
  PolicyEnforcementMode,
  PolicyProperty,
  PolicyValidationMode,
} from '@aws-mdaa/bedrock-constructs';

/**
 * Configuration for the policy engine itself.
 *
 * Use cases: naming and documenting the engine
 *
 * AWS: AWS::BedrockAgentCore::PolicyEngine
 *
 * Validation: name is required
 */
export interface PolicyEngineProperty {
  /**
   * Logical policy engine name. MDAA-named and sanitized to the Policy Engine name pattern
   * (`^[A-Za-z][A-Za-z0-9_]*$`).
   *
   * Use cases: policy engine identification
   *
   * AWS: AWS::BedrockAgentCore::PolicyEngine Name
   *
   * Validation: Required; String
   **/
  readonly name: string;
  /**
   * Description of the policy engine.
   *
   * Use cases: documentation, operational clarity
   *
   * AWS: AWS::BedrockAgentCore::PolicyEngine Description
   *
   * Validation: Optional; String; 1-4096 characters
   **/
  readonly description?: string;
}

/**
 * Identifies the gateway a policy's Cedar statements are written against, so MDAA can substitute
 * two tokens in each policy's `cedarFile` that cannot be hardcoded: the gateway's ARN (unknown
 * until deploy) and each gateway target's MDAA-derived, sanitized name (known at synth, but not
 * computable by this module on its own - see {@link moduleName}).
 *
 * Use cases: writing a Cedar rule once, scoped to a specific gateway and its tools, without
 * hardcoding deploy-time ARNs or re-deriving MDAA's own naming/sanitization by hand
 *
 * Validation: Optional (only required when a `cedarFile` actually uses one of the tokens below;
 * see {@link BedrockAgentcorePolicyL3Construct.substituteCedarTokens})
 */
export interface GatewayReferenceProperty {
  /**
   * The attached gateway's ARN. Substituted verbatim for every `{{gateway_arn}}` token in each
   * policy's `cedarFile` (e.g. `resource == AgentCore::Gateway::"{{gateway_arn}}"`) - the gateway's
   * ARN includes a generated suffix unknown until deploy, so it cannot be written into the Cedar
   * file as a literal.
   *
   * Use cases: scoping a rule's `resource` to the specific gateway this policy engine is attached to
   *
   * AWS: AWS::BedrockAgentCore::Gateway Arn (via the gateway module's published SSM parameter)
   *
   * Validation: Required when `gatewayReference` is set; String - a literal ARN, or an
   * `ssm:`/`ssm-domain:`/`ssm-env:` reference to the gateway module's own published ARN parameter
   * (e.g. `ssm-domain:/bedrock-builder/gateway/<name>/arn`), resolved by MDAA's config loader to a
   * CDK token before this construct sees it. A raw `{{resolve:...}}` string is not accepted: its
   * braces are rejected by the leftover-token check on the substituted Cedar text.
   **/
  readonly arn: string;
  /**
   * The MDAA module name (the `mdaa.yaml` module key, e.g. `agent-gateway`) of the
   * `@aws-mdaa/bedrock-builder` module that deployed the attached gateway. Used, together with this
   * module's own org/env/domain, to reconstruct the exact naming context the Gateway module used -
   * re-deriving each gateway target's sanitized name with the shared `deriveGatewayTargetName`
   * function, so `{{target:<key>}}` substitutes to the identical prefix the Gateway module assigns
   * that target's tools (`<that>___<tool>`).
   *
   * This module and the Gateway module are deployed as separate stacks with no object reference
   * between them, and each MDAA module is its own CDK app, so this module re-scopes only the module
   * name. The Gateway module must therefore share this module's org, env, domain and custom naming
   * - a policy module in a different domain or env derives a different target name, and
   * `CreatePolicy` fails at deploy with "Action ... is not defined in the schema". The value is
   * lower-cased, because MDAA lower-cases `module_name`.
   *
   * Use cases: writing `{{target:<key>}}` once per target key instead of hardcoding each tool's
   * MDAA-sanitized name prefix
   *
   * Validation: Required when `gatewayReference` is set and any `cedarFile` uses a
   * `{{gateway_arn}}` or `{{target:<key>}}` token; String - must match the Gateway module's own
   * `mdaa.yaml` module key (case-insensitive) (not validated against the other stack - a mismatch produces a wrong, not missing,
   * substitution)
   **/
  readonly moduleName: string;
}

/**
 * Configuration for a Bedrock AgentCore Policy Engine and its Cedar policies. MDAA enforces
 * compliance-by-default: an always-on customer-managed KMS CMK, and a required (no-default)
 * `enforcementMode` per policy.
 *
 * Use cases: deterministic, out-of-band tool authorization for Gateway-fronted agent tools
 *
 * AWS: Amazon Bedrock AgentCore Policy
 *
 * Validation: policyEngine.name is required; dataAdminRoles is required (an empty array when
 * kmsKeyArn supplies an existing key, matching the bedrock-builder module's KMS pattern)
 */
export interface BedrockAgentcorePolicyProps {
  /**
   * The policy engine this module provisions.
   *
   * Use cases: the single policy engine this module deploys
   *
   * AWS: AWS::BedrockAgentCore::PolicyEngine
   *
   * Validation: Required; {@link PolicyEngineProperty}
   **/
  readonly policyEngine: PolicyEngineProperty;
  /**
   * Cedar policies to register against the engine, keyed by a logical policy name.
   *
   * Use cases: tool authorization rules
   *
   * AWS: AWS::BedrockAgentCore::Policy (one per entry)
   *
   * Validation: Optional; map of {@link PolicyProperty} - an engine with zero policies is valid
   * (useful in LOG_ONLY review before any policy exists)
   **/
  readonly policies?: PoliciesMap;
  /**
   * Admin roles granted key-admin access to the KMS key the module creates. Unused when
   * `kmsKeyArn` supplies an existing key (pass an empty array in that case). When `kmsKeyArn` is
   * omitted (the module creates the key), at least one role must be same-account: `MdaaKmsKey`
   * forces `RemovalPolicy.RETAIN`, so a key created with no same-account admin role is retained
   * after stack teardown administrable only via the account root - rejected at synth rather than
   * left as an operational surprise.
   *
   * Use cases: administrative access to the module-created CMK
   *
   * AWS: IAM roles for KMS key administration
   *
   * Validation: Required; MdaaRoleRef[]; at least one same-account role when `kmsKeyArn` is omitted
   **/
  readonly dataAdminRoles: MdaaRoleRef[];
  /**
   * Existing customer-managed KMS key ARN for the policy engine. If omitted, one is created
   * automatically. The engine is a pure key consumer either way - it never creates, imports, or
   * mutates the key itself.
   *
   * AgentCore Policy performs KMS operations via a Forward Access Session: `CreatePolicyEngine`
   * calls `kms:CreateGrant` using the *deploying principal's* own credentials, not a service
   * principal. A module-created key's default `trustAccountIdentities` statement already covers
   * this; an existing key's provisioner must grant `kms:CreateGrant`/`Decrypt`/`GenerateDataKey`/
   * `DescribeKey` to the account's IAM principals (scoped via `kms:ViaService`), not to
   * `bedrock-agentcore.amazonaws.com`. Once a policy engine is encrypted with a key, the key can
   * never be changed or removed (an AWS limitation, not an MDAA one).
   *
   * Use cases: customer-controlled encryption, key reuse across modules
   *
   * AWS: AWS::BedrockAgentCore::PolicyEngine EncryptionKeyArn
   *
   * Validation: Optional; String; a literal KMS key ARN, or an `ssm:`/`ssm-domain:`/`ssm-env:`
   * reference resolved by MDAA's config loader to a CDK token before this construct sees it
   * (`kms.Key.fromKeyArn` accepts a token ARN).
   **/
  readonly kmsKeyArn?: string;
  /**
   * Identifies the gateway this engine's policies are written against, enabling `{{gateway_arn}}`
   * and `{{target:<key>}}` token substitution in every policy's `cedarFile`. Omit when no
   * `cedarFile` uses either token.
   *
   * Use cases: writing Cedar rules once per gateway/target instead of hardcoding deploy-time ARNs
   * or re-deriving MDAA's gateway-target naming by hand
   *
   * AWS: n/a (an MDAA cross-module convenience, not an AWS resource property)
   *
   * Validation: Optional; {@link GatewayReferenceProperty} - required only if some `cedarFile`
   * actually contains one of the tokens it enables
   **/
  readonly gatewayReference?: GatewayReferenceProperty;
}

/** L3 construct props combining the policy config with MDAA infrastructure properties. */
export interface BedrockAgentcorePolicyL3ConstructProps extends MdaaL3ConstructProps, BedrockAgentcorePolicyProps {}

/**
 * MDAA L3 construct that deploys a compliant Bedrock AgentCore Policy Engine and its Cedar
 * policies. It resolves the engine's customer-managed KMS CMK (created or referenced), reads each
 * policy's Cedar statement from its `cedarFile`, and composes the compliant `MdaaAgentcorePolicyEngine`
 * / `MdaaAgentcorePolicy` L2s (which own the resource-level compliance invariants).
 *
 * Deliberately does not provision any log-delivery pipeline: AgentCore Policy has no vended
 * CloudWatch Logs delivery (absent from AWS's supported-log-delivery-source list; AWS's own docs
 * state gateway application logs don't include policy decisions). Decision visibility is AWS's
 * always-on CloudWatch metrics (`AllowDecisions`/`DenyDecisions`/etc. in `AWS/Bedrock-AgentCore`)
 * plus Gateway span data when tracing is enabled on the attached gateway - both outside this
 * module's scope to provision.
 */
export class BedrockAgentcorePolicyL3Construct extends MdaaL3Construct {
  public readonly policyEngine: MdaaAgentcorePolicyEngine;
  public readonly policyEngineKmsKey: IKey;
  public readonly policies: { [policyName: string]: MdaaAgentcorePolicy } = {};
  protected readonly props: BedrockAgentcorePolicyL3ConstructProps;

  constructor(scope: Construct, id: string, props: BedrockAgentcorePolicyL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    // Fail fast on a policy-name collision before building any resource (the L2 would otherwise
    // deploy two policies that resolve to the same AWS Policy Name and fail with a deploy-time
    // ConflictException).
    assertUniquePolicyNames(this.props.naming, Object.keys(props.policies ?? {}));

    // 1. Resolve the CMK - created by MDAA or referenced via kmsKeyArn. See kmsKeyArn's doc for
    //    why a module-created key needs no extra resource-policy statement here (unlike Gateway).
    this.policyEngineKmsKey = this.getOrCreateKmsKey(props);

    // 2. Build the compliant policy engine (L2), which enforces the engine-resource compliance
    //    invariants (CMK always present, name sanitized).
    this.policyEngine = new MdaaAgentcorePolicyEngine(this, 'PolicyEngine', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      policyEngineName: props.policyEngine.name,
      description: props.policyEngine.description,
      kmsKeyArn: this.policyEngineKmsKey.keyArn,
    });

    // 3. Build each policy (L2), reading its Cedar statement from disk.
    this.createPolicies(props);

    // 4. Publish the KMS key ARN owned by this construct. The engine's own attributes (arn / id)
    //    and each policy's (arn / id) are published by their respective L2s.
    this.storeSSMParameters(props.policyEngine.name);
  }

  /**
   * Resolves the policy engine's CMK: an existing key by ARN, or a module-created `MdaaKmsKey`
   * with key-admin access granted to `dataAdminRoles`.
   */
  private getOrCreateKmsKey(props: BedrockAgentcorePolicyL3ConstructProps): IKey {
    if (props.kmsKeyArn) {
      return kms.Key.fromKeyArn(this, 'ImportedPolicyEngineKmsKey', props.kmsKeyArn);
    }
    const dataAdminRoles = props.roleHelper.resolveRoleRefsWithOrdinals(props.dataAdminRoles, 'DataAdmin');
    // Fail fast when auto-creating the key with no same-account admin role: MdaaKmsKey forces
    // RemovalPolicy.RETAIN, so a key created with no admin role is retained after stack teardown
    // administrable only via the account root - a cross-account role does not help, because KMS
    // honours a cross-account grant only for cryptographic/grant/describe operations, never for
    // key management (mirrors the same safeguard in healthlake-l3-construct).
    if (!dataAdminRoles.some(role => !role.isCrossAccount())) {
      throw new Error(
        'dataAdminRoles must contain at least one same-account role when a KMS key is auto-created ' +
          '(kmsKeyArn is not provided). The auto-created policy engine CMK is retained on stack deletion and ' +
          'needs at least one scoped role able to administer it. Provide dataAdminRoles, or supply kmsKeyArn ' +
          'to use an externally-managed key.',
      );
    }
    return new MdaaKmsKey(this, 'PolicyEngineKmsKey', {
      naming: this.props.naming,
      createParams: props.createParams,
      createOutputs: props.createOutputs,
      keyAdminRoles: dataAdminRoles,
    });
  }

  /**
   * Builds one {@link MdaaAgentcorePolicy} (L2) per entry in `props.policies`, each reading its
   * Cedar statement from `cedarFile`. No-op when no policies are configured - an engine with zero
   * policies is valid (useful for LOG_ONLY review before any policy exists).
   */
  private createPolicies(props: BedrockAgentcorePolicyL3ConstructProps): void {
    let previousPolicy: MdaaAgentcorePolicy | undefined;
    Object.entries(props.policies ?? {}).forEach(([policyName, policyConfig]) => {
      const rawCedarStatement = readCedarFile(policyName, policyConfig.cedarFile);
      const cedarStatement = substituteCedarTokens(policyName, rawCedarStatement, () =>
        this.resolveGatewayReference(policyName, props.gatewayReference),
      );

      const policy = new MdaaAgentcorePolicy(this, `policy-${policyName}`, {
        naming: this.props.naming,
        createParams: this.props.createParams,
        createOutputs: this.props.createOutputs,
        policyName,
        policyEngineId: this.policyEngine.attrPolicyEngineId,
        cedarStatement,
        enforcementMode: policyConfig.enforcementMode,
        description: policyConfig.description,
        validationMode: policyConfig.validationMode,
      });

      // Explicit dependency so the engine is fully created before the service accepts policies
      // against it, mirroring the explicit gateway/target dependency in the Gateway L3 (the
      // policyEngineId attribute reference already implies a CloudFormation dependency; this
      // makes the ordering intent explicit rather than relying on that inference alone).
      policy.node.addDependency(this.policyEngine);

      // Chain each policy to the previous one so CloudFormation creates them one at a time, in
      // config order. With FAIL_ON_ANY_FINDINGS the service validates each new policy against those
      // already in the engine, so a forbid that narrows a permit is rejected as "Overly Restrictive"
      // if it is created first. List permits before the forbids that narrow them.
      if (previousPolicy) {
        policy.node.addDependency(previousPolicy);
      }
      previousPolicy = policy;

      this.policies[policyName] = policy;
    });
  }

  /**
   * Resolves the `{{gateway_arn}}` / `{{target:<key>}}` tokens against `gatewayReference`. Called
   * only for a Cedar file that actually contains a canonical token. `{{target:<key>}}` resolves to
   * the exact sanitized target name the Gateway module assigns that target (`deriveGatewayTargetName`,
   * re-run against this module's own naming re-scoped to `gatewayReference.moduleName` via
   * `withModuleName` - the Gateway module must share this module's org/env/domain/custom naming, so
   * only the module name differs).
   *
   * @throws Error naming the policy if `gatewayReference` is not configured, its `arn`/`moduleName`
   * is empty, or the ARN is a literal containing a quote, backslash or newline
   */
  private resolveGatewayReference(
    policyName: string,
    gatewayReference: GatewayReferenceProperty | undefined,
  ): CedarTokenResolver {
    if (!gatewayReference) {
      throw new Error(
        `Policy "${policyName}" cedarFile uses a {{gateway_arn}} or {{target:<key>}} token, but no ` +
          'gatewayReference was configured to resolve it. Set gatewayReference.arn and ' +
          'gatewayReference.moduleName, or remove the token from the Cedar file.',
      );
    }
    if (!gatewayReference.arn || !gatewayReference.moduleName) {
      throw new Error(
        `Policy "${policyName}" cedarFile uses a gatewayReference token, but gatewayReference.arn ` +
          'and gatewayReference.moduleName must both be non-empty.',
      );
    }
    // The ARN is spliced into a quoted Cedar string. A literal value that could end that string or
    // the line is rejected. An unresolved CDK token (an `ssm:` reference) has no value at synth, so it
    // cannot be checked here; it comes from the gateway module's own published ARN.
    if (!Token.isUnresolved(gatewayReference.arn) && /["\\\r\n]/.test(gatewayReference.arn)) {
      throw new Error(
        `Policy "${policyName}" gatewayReference.arn must not contain quotes, backslashes or newlines, ` +
          'since it is substituted into a quoted Cedar string.',
      );
    }
    const gatewayTargetNaming = this.props.naming.withModuleName(gatewayReference.moduleName.toLowerCase());
    return {
      gatewayArn: gatewayReference.arn,
      targetName: key => deriveGatewayTargetName(gatewayTargetNaming, key),
    };
  }

  /**
   * Publishes the SSM parameter / output owned by this construct: the KMS key ARN. The engine's
   * own attributes (arn / id) and each policy's (arn / id) are published by the L2s.
   */
  private storeSSMParameters(policyEngineName: string): void {
    new MdaaParamAndOutput(this, {
      resourceType: 'policy-engine',
      resourceId: policyEngineName,
      name: 'kms-key-arn',
      value: this.policyEngineKmsKey.keyArn,
      ...this.props,
    });
  }
}
