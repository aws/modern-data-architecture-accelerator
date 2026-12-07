/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  assertUniquePolicyNames,
  deriveGatewayTargetName,
  GatewayExceptionLevel,
  GatewayPolicyEngineMode,
  GatewayTargetProps,
  MAX_GATEWAY_NAME_LENGTH,
  MdaaAgentcoreGateway,
  MdaaAgentcoreGatewayTarget,
  MdaaAgentcorePolicy,
  MdaaAgentcorePolicyEngine,
  PoliciesMap,
  readCedarFile,
  substituteCedarTokens,
  McpProtocolConfigurationProperty,
  InterceptorConfigurationsProperty,
  sanitizeGatewayName,
  validateInterceptorConfigurations,
  validatePolicyEngineConfiguration,
  validateTargetConfiguration,
} from '@aws-mdaa/bedrock-constructs';
import { createMdaaVendedLogDelivery, DataProtectionProperty } from '@aws-mdaa/cloudwatch-constructs';
import { MdaaNagSuppressions, MdaaParamAndOutput } from '@aws-mdaa/construct';
import {
  AgentcoreAuthorizerConfigProperty,
  buildCustomJwtAuthorizer,
  resolveAuthorizerType,
  validateLogRetentionDays,
} from '@aws-mdaa/agentcore-shared';
import { FunctionProps, LambdaFunctionL3Construct } from '@aws-mdaa/dataops-lambda-l3-construct';
import { MdaaManagedPolicy, MdaaRole } from '@aws-mdaa/iam-constructs';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { Stack } from 'aws-cdk-lib';
import { Effect, IRole, PolicyDocument, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { IKey } from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

export { FunctionProps } from '@aws-mdaa/dataops-lambda-l3-construct';
export {
  AgentcoreAuthorizerConfigProperty,
  CustomJwtAuthorizerProperty,
  AuthorizerType,
} from '@aws-mdaa/agentcore-shared';
// Re-export the L2 (`@aws-mdaa/bedrock-constructs`) public surface so importers of this L3 keep working.
export {
  MAX_GATEWAY_NAME_LENGTH,
  MdaaAgentcoreGateway,
  MdaaAgentcoreGatewayTarget,
  McpProtocolConfigurationProperty,
  GatewayPolicyEngineConfigurationProperty,
  GatewayPolicyEngineMode,
  sanitizeGatewayName,
  validateInterceptorConfigurations,
  validatePolicyEngineConfiguration,
  buildProtocolConfiguration,
  buildInterceptorConfigurations,
  GatewayExceptionLevel,
  GatewayTargetProps,
  GatewayTargetConfigurationProperty,
  GatewayTargetLambdaProperty,
  GatewayTargetOpenApiProperty,
  GatewayTargetSmithyProperty,
  GatewayTargetMcpServerProperty,
  GatewayTargetApiGatewayProperty,
  GatewayTargetToolSchemaProperty,
  GatewayTargetToolDefinitionProperty,
  GatewayTargetSchemaDefinitionProperty,
  GatewayTargetS3Property,
  GatewayTargetCredentialProperty,
  GatewayTargetCredentialProviderType,
} from '@aws-mdaa/bedrock-constructs';

/**
 * Map of gateway targets (tools), keyed by a logical target name. The key becomes the target's
 * resource id (construct id `gateway-target-<name>` and SSM path).
 *
 * Use cases: registering one or more tool sources against the gateway
 *
 * AWS: AWS::BedrockAgentCore::GatewayTarget (one per entry)
 *
 * Validation: Optional; each value is a {@link GatewayTargetProps}
 */
export type GatewayTargetsMap = { [targetName: string]: GatewayTargetProps };

/**
 * Lambda interceptor configuration. Interceptors run custom code during gateway invocations
 * (REQUEST before the target call, RESPONSE after) - the in-scope per-tool authorization mechanism.
 *
 * Use cases: per-tool/operation/parameter authorization, request/response transformation
 *
 * AWS: AWS::BedrockAgentCore::Gateway GatewayInterceptorConfiguration
 *
 * Validation: at most one REQUEST and one RESPONSE interceptor (max 2 total)
 */
export interface GatewayInterceptorConfigurationsProperty {
  /**
   * Interception points at which this interceptor runs.
   *
   * Use cases: request validation, response transformation
   *
   * AWS: GatewayInterceptorConfiguration InterceptionPoints
   *
   * Validation: Required; non-empty subset of ['REQUEST', 'RESPONSE']
   **/
  readonly interceptionPoints: ('REQUEST' | 'RESPONSE')[];
  /**
   * Inline definition of the interceptor Lambda. MDAA deploys it (via `LambdaFunctionL3Construct`,
   * encrypted with the gateway CMK) and wires the gateway to its ARN; its execution role comes from
   * `roleArn`. Provide exactly one of `lambdaFunction` or `lambdaArn`.
   *
   * Use cases: custom interception logic deployed from config
   *
   * AWS: LambdaInterceptorConfiguration Arn (resolved from the deployed function)
   *
   * Validation: exactly one of lambdaFunction / lambdaArn; FunctionProps (functionName, srcDir, handler, runtime, roleArn, ...)
   **/
  readonly lambdaFunction?: FunctionProps;
  /**
   * ARN of an already-deployed interceptor Lambda (alternative to inline `lambdaFunction`). MDAA
   * deploys nothing; it wires the gateway to this ARN and grants scoped `lambda:InvokeFunction`. For
   * orchestrating modules that own the Lambda in a shared pool.
   *
   * Use cases: referencing an interceptor Lambda owned by an orchestrating module or defined elsewhere
   *
   * AWS: LambdaInterceptorConfiguration Arn
   *
   * Validation: exactly one of lambdaFunction / lambdaArn; when present, a Lambda function ARN
   **/
  readonly lambdaArn?: string;
  /**
   * Whether to pass inbound request headers to the interceptor. Defaults to false, since headers
   * may contain sensitive authorization tokens.
   *
   * Use cases: header-aware interception
   *
   * AWS: InterceptorInputConfiguration PassRequestHeaders
   *
   * Validation: Optional; Boolean
   * @default false
   **/
  readonly passRequestHeaders?: boolean;
}

/**
 * Gateway audit log-delivery configuration. Controls the CMK-encrypted CloudWatch Logs vended
 * delivery pipeline this construct provisions (the service configures no log destination itself).
 *
 * Use cases: audit logging, retention tuning, opt-out
 *
 * AWS: AWS::Logs::DeliverySource / DeliveryDestination / Delivery + a CWL destination log group
 *
 * Validation: Optional; omit for the compliant default (enabled, indefinite retention)
 */
export interface GatewayLogDeliveryProperty {
  /**
   * Whether to provision the vended log-delivery pipeline. Defaults to `true` (audit-by-default).
   * Set `false` to opt out - not recommended, as gateway audit logs are then not captured.
   *
   * Use cases: opting out of audit log capture
   *
   * AWS: gates creation of the DeliverySource / DeliveryDestination / Delivery + destination log group
   *
   * Validation: Optional; Boolean
   * @default true
   **/
  readonly enabled?: boolean;
  /**
   * Retention (in days) for the destination log group. Accepts any CloudWatch Logs `RetentionDays`
   * value (e.g. 7, 30, 90, 365); `9999` (`RetentionDays.INFINITE`) means never-expire and can be set
   * explicitly to lock indefinite retention into config. Omitting the field is equivalent to `9999`
   * (the MDAA audit-log default) so logs are never silently dropped; set a finite value for cost or a
   * compliance window.
   *
   * Use cases: cost control, compliance retention windows
   *
   * AWS: AWS::Logs::LogGroup RetentionInDays
   *
   * Validation: Optional; must be a valid CloudWatch Logs RetentionDays value (9999 for never-expire)
   * - validated at synth (an unsupported value throws from the constructor rather than failing at deploy)
   * @default 9999
   **/
  readonly logRetentionDays?: number;
  /**
   * Additional AWS-managed data identifiers to mask in the destination log group's events, on top
   * of the always-on built-in set (email addresses, SSNs, credit card numbers, names, addresses,
   * phone numbers, IP addresses). The gateway's audit log can carry tool call arguments, which may
   * contain sensitive data, so this log group is masked the same way the Runtime module masks its
   * own logs. This field only adds identifiers; it cannot reduce or disable the built-in floor.
   *
   * Use cases: stricter PII masking on gateway audit logs, organization-specific identifier requirements
   *
   * AWS: CloudWatch Logs managed data identifiers
   *
   * Validation: Optional; {@link DataProtectionProperty}; additionalIdentifiers must be valid AWS
   * data identifier names
   **/
  readonly dataProtection?: DataProtectionProperty;
}

/**
 * Configuration for a Bedrock AgentCore Gateway - a managed MCP server fronting an agent's tools.
 * MDAA enforces compliance-by-default: an always-on customer-managed KMS CMK, the inbound authorizer
 * restricted to CUSTOM_JWT or AWS_IAM, and scoped customer-managed execution policies.
 *
 * Use cases: unified MCP tool surface, per-tool authorization via interceptors, compliant gateway deployment
 *
 * AWS: Amazon Bedrock AgentCore Gateway
 *
 * Validation: authorizerConfiguration is optional (omit customJwt for AWS IAM)
 *
 * Name-less base of the gateway config surface (every field except `gatewayName` and `targets`), so
 * an orchestrating module (bedrock-builder) can key a gateway by name and add its own target-reference
 * model, while {@link BedrockAgentcoreGatewayProps} adds `gatewayName`/`targets` back for direct use.
 * (jsii forbids `Omit`/`Pick`, hence a hand-authored base interface rather than a derived type.)
 */
export interface GatewayConfigProps {
  /**
   * Description of the gateway.
   *
   * Use cases: documentation, operational clarity
   *
   * AWS: AWS::BedrockAgentCore::Gateway Description
   *
   * Validation: Optional; String; 1-200 characters (AWS documents no character-set restriction)
   **/
  readonly description?: string;
  /**
   * Inbound authorization configuration (shared with the AgentCore Runtime module). Provide
   * `customJwt` for JWT/OIDC inbound auth, or omit it to use AWS IAM (SigV4). MDAA does not support
   * `NONE` or `AUTHENTICATE_ONLY`.
   *
   * Use cases: inbound access control
   *
   * AWS: AWS::BedrockAgentCore::Gateway AuthorizerType + AuthorizerConfiguration
   *
   * Validation: Optional; valid customJwt when present (see {@link AgentcoreAuthorizerConfigProperty})
   **/
  readonly authorizerConfiguration?: AgentcoreAuthorizerConfigProperty;
  /**
   * MCP protocol configuration (instructions, search type, supported versions). MCP is the only
   * protocol the service supports, so `protocolType` is always `MCP` (set by the construct). When
   * omitted, the gateway applies the service default (semantic search off). Semantic search is
   * immutable after creation, so enable it here at creation time if needed.
   *
   * Use cases: tool discovery semantics, semantic search
   *
   * AWS: AWS::BedrockAgentCore::Gateway ProtocolConfiguration.Mcp
   *
   * Validation: Optional; McpProtocolConfigurationProperty
   **/
  readonly protocolConfiguration?: McpProtocolConfigurationProperty;
  /**
   * Exception level. Only `DEBUG` is settable; omit to leave the secure service default (INFO).
   * `DEBUG` surfaces more exception detail in responses/logs (possibly sensitive internal error and
   * request context), so use it only for troubleshooting, not in production.
   *
   * Use cases: troubleshooting
   *
   * AWS: AWS::BedrockAgentCore::Gateway ExceptionLevel
   *
   * Validation: Optional; 'DEBUG'
   **/
  readonly exceptionLevel?: GatewayExceptionLevel;
  /**
   * Reference to an existing IAM role for the gateway execution role (by `name`, `arn`, or `id`).
   * If omitted, MDAA auto-creates an MdaaRole with a scoped trust policy. Must be omitted when
   * `policyEngine` is set - the policy-engine grants go only on a dedicated MDAA-created role. Either way MDAA attaches
   * the gateway's required execution permissions (interceptor `lambda:InvokeFunction` when
   * configured; no CloudWatch Logs permissions, as gateways log via vended delivery) - there is no
   * separate "extra policies" field. To grant more, add it to the referenced role's own definition.
   *
   * Use cases: role reuse via a single fully-defined role, or auto-created in place
   *
   * AWS: AWS::BedrockAgentCore::Gateway RoleArn
   *
   * Validation: Optional; MdaaRoleRef
   **/
  readonly role?: MdaaRoleRef;
  /**
   * Lambda interceptors (at most one REQUEST and one RESPONSE).
   *
   * Use cases: per-tool authorization, request/response transformation
   *
   * AWS: AWS::BedrockAgentCore::Gateway InterceptorConfigurations
   *
   * Validation: Optional; GatewayInterceptorConfigurationsProperty[]; max 2 (one per interception point)
   **/
  readonly interceptors?: GatewayInterceptorConfigurationsProperty[];
  /**
   * Gateway audit log delivery. Omit for the compliant default (a CMK-encrypted CloudWatch Logs
   * destination log group plus a vended delivery pipeline on the gateway ARN, indefinite retention).
   *
   * Use cases: audit logging, retention tuning, opt-out
   *
   * AWS: CloudWatch Logs vended delivery (DeliverySource / DeliveryDestination / Delivery)
   *
   * Validation: Optional; {@link GatewayLogDeliveryProperty}
   **/
  readonly logDelivery?: GatewayLogDeliveryProperty;
  /**
   * Cedar Policy Engine for this gateway. Omit for none. Either attach an engine owned by the
   * separate `@aws-mdaa/bedrock-agentcore-policy` module (`policyEngineArn` + `kmsKeyArn`), or have
   * this gateway create its own engine and Cedar policies in its own stack (`policies`) - set exactly
   * one. Cannot be combined with `role`: MDAA attaches the policy-engine grants to a dedicated
   * execution role it creates. `mode` is required with no default - never start an attachment in
   * `ENFORCE`; validate in `LOG_ONLY` against real traffic first.
   *
   * Attaching a policy engine also grants the gateway execution role
   * `bedrock-agentcore:AuthorizeAction`, `PartiallyAuthorizeActions`, and `GetPolicyEngine`, scoped
   * to the policy engine and this gateway's ARNs - without these, AgentCore denies every tool call
   * by default once a policy engine is attached, not merely loses observability. See
   * [AgentCore Gateway and Policy IAM Permissions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-permissions.html).
   *
   * Use cases: deterministic, out-of-band tool authorization
   *
   * AWS: AWS::BedrockAgentCore::Gateway GatewayPolicyEngineConfiguration
   *
   * Validation: Optional; {@link GatewayAttachedPolicyEngineProperty} or {@link GatewayInlinePolicyEngineProperty}
   **/
  readonly policyEngine?: GatewayPolicyEngineProperty;
}

/**
 * Fields every form of a gateway's policy engine shares.
 */
interface GatewayPolicyEngineBase {
  /**
   * Enforcement mode. Required - no default. `LOG_ONLY` evaluates policies and emits decisions
   * without enforcing them; `ENFORCE` allows a call only when an `ACTIVE` `permit` matches and no
   * `ACTIVE` `forbid` does (default deny). Never start an attachment in `ENFORCE` - validate in
   * `LOG_ONLY` against real traffic first.
   *
   * Use cases: safe rollout (LOG_ONLY -> ENFORCE)
   *
   * AWS: GatewayPolicyEngineConfiguration Mode
   *
   * Validation: Required; one of {@link GatewayPolicyEngineMode} (`LOG_ONLY` | `ENFORCE`)
   **/
  readonly mode: GatewayPolicyEngineMode;
}

/**
 * A gateway attached to an existing policy engine (`policyEngineArn` + `kmsKeyArn`), typically one
 * provisioned by the `@aws-mdaa/bedrock-agentcore-policy` module. The `policies` field belongs to the
 * other form and must not be set.
 *
 * Use cases: attaching a CMK-encrypted policy engine owned by the Policy module
 *
 * Validation: Required; `mode`, `policyEngineArn` and `kmsKeyArn`; `policies` not allowed
 */
export interface GatewayAttachedPolicyEngineProperty extends GatewayPolicyEngineBase {
  /**
   * ARN of an existing policy engine to attach (not of a policy), typically the SSM-published
   * `policy-engine/<name>/arn` from the `@aws-mdaa/bedrock-agentcore-policy` module (e.g.
   * `ssm-domain:/agentcore-policy/policy-engine/<name>/arn`). A literal value must contain
   * `:policy-engine/`. Mutually exclusive with `policies`; requires `kmsKeyArn`.
   *
   * Use cases: referencing a policy engine provisioned and owned by the Policy module
   *
   * AWS: GatewayPolicyEngineConfiguration Arn
   *
   * Validation: Required; String; set exactly one of `policyEngineArn` or `policies`
   **/
  readonly policyEngineArn: string;
  /**
   * ARN of the KMS key encrypting the attached policy engine. The gateway execution role needs
   * `kms:Decrypt` on it for `GetPolicyEngine`/`AuthorizeAction` in any `mode`. Required with
   * `policyEngineArn`; not allowed with `policies` (the inline engine is encrypted with the gateway's
   * own KMS key).
   *
   * Use cases: letting the gateway's execution role decrypt the attached policy engine's data
   *
   * AWS: n/a (an IAM grant on the gateway execution role, not a `GatewayPolicyEngineConfiguration`
   * property)
   *
   * Validation: Required; String; literal ARN or `ssm:`/`ssm-domain:`/`ssm-env:` reference; required
   * with `policyEngineArn`
   **/
  readonly kmsKeyArn: string;
}

/**
 * An engine and Cedar policies created in the gateway's own stack. `policyEngineArn` and `kmsKeyArn`
 * belong to the other form and must not be set.
 *
 * Use cases: a gateway that owns its authorization policies, deployed in one `mdaa deploy`
 *
 * Validation: Required; `mode` and `policies`; `policyEngineArn` and `kmsKeyArn` not allowed
 */
export interface GatewayInlinePolicyEngineProperty extends GatewayPolicyEngineBase {
  /**
   * Cedar policies to create, with a policy engine, in this gateway's own stack. MDAA creates the
   * engine (encrypted with the gateway's KMS key), attaches the gateway to it, then creates each policy
   * after the gateway and all of its targets, so the whole gateway deploys in one run. Each
   * `cedarFile` may use `{{gateway_arn}}` and `{{target:<key>}}`, resolved to this gateway's ARN and
   * the deployed names of this gateway's `targets` (`<key>` must be a key of `targets`). Every policy
   * needs an explicit `enforcementMode`, and `ACTIVE` requires `validationMode: FAIL_ON_ANY_FINDINGS`,
   * exactly as in the Policy module. Mutually exclusive with `policyEngineArn`. Use the Policy module
   * instead for policies owned separately from the gateway, or an engine shared by several gateways.
   *
   * Use cases: a gateway that owns its authorization policies, deployed in one `mdaa deploy`
   *
   * AWS: AWS::BedrockAgentCore::PolicyEngine and AWS::BedrockAgentCore::Policy (one per entry)
   *
   * Validation: Required; {@link PoliciesMap}; set exactly one of `policyEngineArn` or `policies`
   **/
  readonly policies: PoliciesMap;
}

/**
 * A gateway's policy-engine configuration: exactly one of the attached form
 * ({@link GatewayAttachedPolicyEngineProperty}: `policyEngineArn` + `kmsKeyArn`) or the inline form
 * ({@link GatewayInlinePolicyEngineProperty}: `policies`). The config schema rejects both set and
 * neither set; the construct repeats the checks at synth for configs that skip the schema.
 *
 * Use cases: attaching a CMK-encrypted policy engine, or deploying a gateway together with its
 * engine and policies in one deploy with no cross-module references
 *
 * Validation: Required; `mode`, plus exactly one of `policyEngineArn` (with `kmsKeyArn`) or `policies`
 */
export type GatewayPolicyEngineProperty = GatewayAttachedPolicyEngineProperty | GatewayInlinePolicyEngineProperty;

/**
 * Every field of either form, all optional. The two forms exclude each other in the config schema, but
 * the construct also receives configs that skipped it, so the synth checks read the fields loosely.
 */
type LooseGatewayPolicyEngine = Pick<GatewayPolicyEngineBase, 'mode'> &
  Partial<Omit<GatewayAttachedPolicyEngineProperty, 'mode'>> &
  Partial<Omit<GatewayInlinePolicyEngineProperty, 'mode'>>;

/**
 * Reads either form of the policy engine loosely. A `null` field (a YAML key left empty, in a config
 * that skipped the schema) counts as unset, so the checks that follow name the problem instead of
 * failing on a raw TypeError.
 */
function toLooseEngine(policyEngine: GatewayPolicyEngineProperty): LooseGatewayPolicyEngine {
  const loose: LooseGatewayPolicyEngine = policyEngine;
  return {
    mode: loose.mode,
    policyEngineArn: loose.policyEngineArn ?? undefined,
    kmsKeyArn: loose.kmsKeyArn ?? undefined,
    policies: loose.policies ?? undefined,
  };
}

function looseEngine(policyEngine: GatewayPolicyEngineProperty | undefined): LooseGatewayPolicyEngine | undefined {
  return policyEngine ? toLooseEngine(policyEngine) : undefined;
}

/** The resolved inputs {@link BedrockAgentcoreGatewayL3Construct} wires into the gateway L2. */
interface GatewayWiring {
  readonly authorizerType: string;
  readonly roleArn: string;
  readonly kmsKeyArn: string;
  readonly interceptorArnConfigs: InterceptorConfigurationsProperty[];
  readonly policyEngine: ResolvedPolicyEngineAttachment | undefined;
}

/** The engine a gateway is attached to, once resolved from either form of {@link GatewayPolicyEngineProperty}. */
interface ResolvedPolicyEngineAttachment {
  readonly policyEngineArn: string;
  readonly kmsKeyArn: string;
  readonly mode: GatewayPolicyEngineMode;
}

/**
 * Full configuration for a standalone Bedrock AgentCore Gateway: the name-less {@link GatewayConfigProps}
 * plus the gateway's own `gatewayName` and its inline `targets` map. This is the props shape for direct
 * use of {@link BedrockAgentcoreGatewayL3Construct}.
 *
 * Use cases: unified MCP tool surface, per-tool authorization via interceptors, compliant gateway deployment
 *
 * AWS: Amazon Bedrock AgentCore Gateway
 *
 * Validation: gatewayName is required; authorizerConfiguration is optional (omit customJwt for AWS IAM)
 */
export interface BedrockAgentcoreGatewayProps extends GatewayConfigProps {
  /**
   * Unique name for the gateway. MDAA-named and sanitized to the gateway name pattern
   * (`^([0-9a-zA-Z][-]?){1,48}$`).
   *
   * Use cases: gateway identification
   *
   * AWS: AWS::BedrockAgentCore::Gateway Name
   *
   * Validation: Required; String
   **/
  readonly gatewayName: string;
  /**
   * Tools to register against the gateway, keyed by a logical target name. Gateway and targets
   * deploy in one stack, so each target is wired in-process (no SSM round-trip): one
   * `AWS::BedrockAgentCore::GatewayTarget` per entry. For a Lambda tool source the execution role
   * is granted scoped `lambda:InvokeFunction` on the target Lambda.
   *
   * Use cases: exposing MCP tools through the gateway
   *
   * AWS: AWS::BedrockAgentCore::GatewayTarget (one per entry)
   *
   * Validation: Optional; map of {@link GatewayTargetProps}
   **/
  readonly targets?: GatewayTargetsMap;
  /**
   * The customer-managed KMS key for gateway encryption, provided by the caller. The gateway is a
   * pure key consumer - it never provisions, imports, or mutates the key - so it is never left on an
   * AWS-managed key. A live {@link IKey} construct input (not part of the serializable
   * {@link GatewayConfigProps}), hence on the standalone construct props.
   *
   * This is the gateway's own encryption key, unrelated to the policy engine's key (see
   * `policyEngine.kmsKeyArn`, which the execution role is granted `kms:Decrypt` on only). The key's
   * provisioner must already grant, on the key policy: the execution role's encryption use
   * (`kms:DescribeKey`/`kms:Decrypt`/`kms:GenerateDataKey` and a `kms:ViaService`-scoped
   * `kms:CreateGrant`), plus the CloudWatch Logs at-rest + `delivery.logs.amazonaws.com` use for the
   * audit-log pipeline.
   *
   * Use cases: caller-resolved / shared-per-module CMK, dedicated per-gateway CMK
   *
   * AWS: AWS::BedrockAgentCore::Gateway KmsKeyArn
   *
   * Validation: Required; an IKey pre-granted for the gateway service role and CloudWatch Logs
   **/
  readonly kmsKey: IKey;
}

/** L3 construct props combining gateway config with MDAA infrastructure properties. */
export interface BedrockAgentcoreGatewayL3ConstructProps extends MdaaL3ConstructProps, BedrockAgentcoreGatewayProps {}

/**
 * MDAA L3 construct that deploys a compliant Bedrock AgentCore Gateway (MCP server). It orchestrates
 * the gateway's dependencies - an always-on customer-managed KMS CMK, a scoped execution role, and
 * optional interceptor Lambda functions - wires them into the compliant `MdaaAgentcoreGateway` L2
 * (which owns the gateway-resource compliance invariants), and publishes SSM outputs.
 */
export class BedrockAgentcoreGatewayL3Construct extends MdaaL3Construct {
  public readonly gateway: MdaaAgentcoreGateway;
  public readonly gatewayRole: IRole;
  public readonly gatewayKmsKey: IKey;
  /** The gateway's targets, keyed by their config key. Empty when the gateway has no targets. */
  public readonly targets: { [targetName: string]: MdaaAgentcoreGatewayTarget } = {};
  /** The engine created for inline `policyEngine.policies`; undefined for an attached engine or none. */
  public readonly policyEngine?: MdaaAgentcorePolicyEngine;
  /** The Cedar policies created for inline `policyEngine.policies`, keyed by policy key. */
  public readonly policies: { [policyName: string]: MdaaAgentcorePolicy } = {};
  protected readonly props: BedrockAgentcoreGatewayL3ConstructProps;

  constructor(scope: Construct, id: string, props: BedrockAgentcoreGatewayL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    // Resolve inbound auth to the AWS authorizerType (CUSTOM_JWT with a customJwt authorizer,
    // otherwise AWS_IAM).
    const authorizerType = resolveAuthorizerType(props.authorizerConfiguration);
    // Fail fast on interceptor limits and the exactly-one-Lambda-source rule before deploying any
    // functions (the L2 re-validates as a backstop).
    validateInterceptorConfigurations(props.interceptors);
    this.validateInterceptorLambdaSources(props.interceptors);
    // Fail fast at synth on an invalid log-retention value; CloudWatch Logs RetentionDays accepts
    // only a fixed set of values, and CloudFormation would otherwise reject it at deploy. `9999`
    // (RetentionDays.INFINITE) is accepted as an explicit never-expire choice - the CDK log group
    // renders it as no RetentionInDays, the same never-expire result as omitting the field.
    validateLogRetentionDays(props.logDelivery?.logRetentionDays, 'logDelivery.logRetentionDays');
    // Fail fast on an invalid policyEngine shape and on policy-name collisions before any resource is
    // built (the inline form's `mode` is checked once its engine exists; the L2 re-validates
    // the attachment as a backstop). kmsKeyArn and policies are L3-only fields the generic L2
    // config shape does not carry, so they are validated here instead.
    const attachedEngine = this.validatePolicyEngine(props);
    this.assertInlinePolicyKeys(props);

    // Resolve the MDAA-named, sanitized gateway name once, to scope the auto-created role's
    // trust-policy `aws:SourceArn` to this gateway's ARN prefix. MdaaAgentcoreGateway derives the
    // same name for the resource - both MUST use MAX_GATEWAY_NAME_LENGTH so the truncated names (and
    // thus the SourceArn prefix) match, or the trust policy would not admit the gateway.
    const gatewayResourceName = sanitizeGatewayName(
      this.props.naming
        .withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_GATEWAY)
        .resourceName(props.gatewayName, MAX_GATEWAY_NAME_LENGTH),
    );
    // Shared by the auto-created role's trust policy and the policy-engine access grant below -
    // both need an ARN pattern for a gateway that does not exist yet.
    const gatewayArnPattern = this.gatewayArnPattern(gatewayResourceName);

    // 1. Resolve the execution role - created by MDAA or referenced (`role` by name/arn/id) - and
    //    attach the scoped execution permissions (the bedrock-builder pattern). The interceptor
    //    lambda:InvokeFunction grant is added later (step 4), once the functions exist.
    const { role, roleArn } = this.createOrReferenceGatewayRole(props, gatewayArnPattern);
    this.gatewayRole = role;

    // 2. Use the caller-provided KMS CMK as-is. The gateway is a pure key consumer; all key grants
    //    are the responsibility of whoever provisions the key.
    this.gatewayKmsKey = props.kmsKey;

    // 3. Deploy each interceptor's inline Lambda (encrypted with the gateway CMK) and map each
    //    interceptor to its deployed function ARN.
    const interceptorArnConfigs = this.buildInterceptorFunctions(props, this.gatewayKmsKey.keyArn);

    // 4. Grant scoped lambda:InvokeFunction on the interceptor ARNs to the gateway role, and - when
    //    a policy engine is attached - the three permissions AgentCore requires to evaluate Cedar
    //    policies through it.
    const interceptorInvokePolicy = this.grantInterceptorInvoke(role, interceptorArnConfigs);
    this.policyEngine = this.createInlinePolicyEngine(props.policyEngine);
    const policyEngineAttachment = this.resolvePolicyEngine(props, attachedEngine);
    const policyEnginePolicy = this.grantPolicyEngineAccess(role, policyEngineAttachment, gatewayArnPattern);

    // 5. Build the compliant gateway (L2), which enforces the gateway-resource compliance invariants
    //    (CMK always present, authorizer restricted, protocolType MCP, name sanitized).
    this.gateway = this.createGateway(props, {
      authorizerType,
      roleArn,
      kmsKeyArn: this.gatewayKmsKey.keyArn,
      interceptorArnConfigs,
      policyEngine: policyEngineAttachment,
    });

    // The gateway orders its role/KMS/interceptor ARNs implicitly but NOT the interceptor-invoke /
    // policy-engine-access policies, so add explicit edges so the role can invoke/authorize before
    // the service validates the gateway. No cycle: neither policy references the gateway.
    if (interceptorInvokePolicy) {
      this.gateway.node.addDependency(interceptorInvokePolicy);
    }
    if (policyEnginePolicy) {
      this.gateway.node.addDependency(policyEnginePolicy);
    }

    // 5b. Provision the CMK-encrypted vended log-delivery pipeline (audit-by-default). Runs after
    //     the gateway so the delivery source can reference the gateway ARN.
    this.createLogDelivery(props);

    // `bedrock-agentcore:SynchronizeGatewayTargets` is intentionally NOT granted: it is a
    // control-plane action for the DEPLOYING principal (the CDK CloudFormation execution role), not
    // the gateway's execution role. See the README "Semantic Search" section.

    // 6. Publish the role / KMS SSM parameters owned by this construct (the gateway's own attributes
    //    are published by the L2).
    this.storeSSMParameters(props.gatewayName, roleArn);

    // 7. Register the gateway's targets (tools), wired in-process from the gateway object/role.
    this.createTargets(props, role);

    // 8. Create the inline Cedar policies last, after the engine, the gateway and every target:
    //    AgentCore validates a policy's Cedar against the tool schemas of the gateway's targets.
    this.createInlinePolicies(props);
  }

  /**
   * For the inline `policies` form, checks the policy keys before any resource is built: no two keys
   * resolve to the same policy name, and (when outputs are created) no two flatten to the same export
   * key. No-op for the attached form or no policy engine.
   *
   * AWS requires a policy Name to be unique within the account (not just within its engine), and the Policy L2 names a policy from the
   * module naming plus its key only, so each policy is named under this gateway's name (nameScope):
   * two gateways in one module may then use the same policy key. A policy name that collides across
   * gateways (e.g. `billing`/`admin-read` and `billing-admin`/`read`) is checked across the whole
   * module by the bedrock-builder L3.
   *
   * @throws Error naming the first colliding pair
   */
  private assertInlinePolicyKeys(props: BedrockAgentcoreGatewayL3ConstructProps): void {
    const inlinePolicies = looseEngine(props.policyEngine)?.policies;
    if (inlinePolicies === undefined) {
      return;
    }
    const policyKeys = Object.keys(inlinePolicies);
    assertUniquePolicyNames(this.props.naming, policyKeys, props.gatewayName);
    if (props.createOutputs !== false) {
      this.assertUniquePolicyExportKeys(policyKeys);
    }
  }

  /**
   * The engine the gateway attaches to: the validated attached engine, else the engine this gateway
   * created for its inline `policies`.
   *
   * @returns the attachment, or undefined when no policy engine is configured
   */
  private resolvePolicyEngine(
    props: BedrockAgentcoreGatewayProps,
    attachedEngine: ResolvedPolicyEngineAttachment | undefined,
  ): ResolvedPolicyEngineAttachment | undefined {
    return attachedEngine ?? this.inlineEngineAttachment(props.policyEngine);
  }

  /**
   * Validates the `policyEngine` shape before any resource is built: exactly one of `policyEngineArn`
   * or `policies`; `kmsKeyArn` required with `policyEngineArn` and rejected with `policies`; and no
   * caller-provided `role`. The ARN form also runs the L2 {@link validatePolicyEngineConfiguration}
   * (the inline form's `mode` is checked once its engine ARN exists, in
   * {@link inlineEngineAttachment}). No-op when no policy engine is configured.
   *
   * @returns the validated attachment for the `policyEngineArn` form; undefined for no policy engine
   *   or for the inline `policies` form
   * @throws Error naming the offending fields
   */
  private validatePolicyEngine(props: BedrockAgentcoreGatewayProps): ResolvedPolicyEngineAttachment | undefined {
    const policyEngine = props.policyEngine;
    if (!policyEngine) {
      return undefined;
    }
    const { policyEngineArn, kmsKeyArn, policies, mode }: LooseGatewayPolicyEngine = toLooseEngine(policyEngine);
    if (policyEngineArn !== undefined && policies !== undefined) {
      throw new Error(
        'policyEngine.policyEngineArn and policyEngine.policies are mutually exclusive: set policyEngineArn ' +
          'to attach an existing policy engine, or policies to create the engine and its policies in this ' +
          'gateway, not both.',
      );
    }
    if (policyEngineArn === undefined && policies === undefined) {
      throw new Error(
        'policyEngine requires exactly one of policyEngineArn (attach an existing policy engine) or policies ' +
          '(create the engine and its policies in this gateway).',
      );
    }
    if (policies !== undefined && kmsKeyArn !== undefined) {
      throw new Error(
        'policyEngine.kmsKeyArn is not allowed with policyEngine.policies: the engine this gateway creates is ' +
          "encrypted with the gateway's own KMS key. Remove kmsKeyArn.",
      );
    }
    if (policyEngineArn !== undefined) {
      validatePolicyEngineConfiguration({ policyEngineArn, mode });
      if (!kmsKeyArn) {
        throw new Error(
          'policyEngine.kmsKeyArn is required when attaching a policy engine to a gateway - the Policy ' +
            "module's engine is always CMK-encrypted, and without this the gateway's execution role " +
            'cannot decrypt it.',
        );
      }
    }
    if (props.role) {
      throw new Error(
        'A policy engine cannot be attached when a caller-provided gateway execution role is configured. ' +
          'Omit role so MDAA can create a dedicated execution role for policy-engine authorization.',
      );
    }
    return policyEngineArn !== undefined && kmsKeyArn ? { policyEngineArn, kmsKeyArn, mode } : undefined;
  }

  /**
   * For the inline `policies` form, creates the policy engine in this stack, named after the
   * gateway and encrypted with the gateway's own KMS key. The engine must exist before the gateway
   * and its access policy, which both reference it. No-op when `policies` is not set.
   *
   * @returns the engine, or undefined when `policies` is not set
   */
  private createInlinePolicyEngine(
    policyEngine: GatewayPolicyEngineProperty | undefined,
  ): MdaaAgentcorePolicyEngine | undefined {
    if (looseEngine(policyEngine)?.policies === undefined) {
      return undefined;
    }
    // createParams/createOutputs are off: the L2's fixed `policy-engine/<name>/*` SSM paths would
    // collide between two gateways in one module; the gateway-scoped paths are published by
    // storePolicySSMParameters instead.
    return new MdaaAgentcorePolicyEngine(this, 'PolicyEngine', {
      naming: this.props.naming,
      createParams: false,
      createOutputs: false,
      policyEngineName: this.props.gatewayName,
      kmsKeyArn: this.gatewayKmsKey.keyArn,
    });
  }

  /**
   * The attachment for the inline engine: its ARN as a CloudFormation reference, the gateway's own
   * KMS key, and `mode`, validated by the L2 {@link validatePolicyEngineConfiguration} (the engine
   * ARN is a token, which that check accepts).
   *
   * @returns the attachment, or undefined when no inline engine was created
   */
  private inlineEngineAttachment(
    policyEngine: GatewayPolicyEngineProperty | undefined,
  ): ResolvedPolicyEngineAttachment | undefined {
    if (!this.policyEngine || !policyEngine) {
      return undefined;
    }
    const attachment = {
      policyEngineArn: this.policyEngine.attrPolicyEngineArn,
      kmsKeyArn: this.gatewayKmsKey.keyArn,
      mode: policyEngine.mode,
    };
    validatePolicyEngineConfiguration(attachment);
    return attachment;
  }

  /**
   * Throws if two policy keys flatten to the same CloudFormation export / SSM path segment (the
   * export name drops every non-word character and is lower-cased), which would fail the deploy with a duplicate
   * export. Keys such as `allow-read` and `allowread` collide this way.
   *
   * @throws Error naming the first colliding pair
   */
  private assertUniquePolicyExportKeys(policyKeys: string[]): void {
    const flattenedToKey = new Map<string, string>();
    policyKeys.forEach(policyKey => {
      const flattened = policyKey.replace(/\W/g, '').toLowerCase();
      const existingKey = flattenedToKey.get(flattened);
      if (existingKey !== undefined) {
        throw new Error(
          `Policy keys "${existingKey}" and "${policyKey}" both resolve to "${flattened}" in the policy's ` +
            'CloudFormation export name; rename one of the policy keys.',
        );
      }
      flattenedToKey.set(flattened, policyKey);
    });
  }

  /**
   * Creates one {@link MdaaAgentcorePolicy} (L2) per entry in `policyEngine.policies`, reading each
   * Cedar statement from its `cedarFile` and resolving `{{gateway_arn}}` to this gateway's ARN and
   * `{{target:<key>}}` to the deployed name of this gateway's target `<key>` - both from this same
   * stack, so no `gatewayReference` is needed. Each policy depends on the engine, the gateway and
   * every target: AgentCore validates the Cedar against the tool schemas of the gateway's targets,
   * so a policy created before a target it names fails. No-op when `policies` is not set.
   *
   * @throws Error if a `{{target:<key>}}` token names a key that is not one of this gateway's targets
   */
  private createInlinePolicies(props: BedrockAgentcoreGatewayProps): void {
    const policies = looseEngine(props.policyEngine)?.policies;
    if (policies === undefined || this.policyEngine === undefined) {
      return;
    }
    const engine = this.policyEngine;
    const targetKeys = Object.keys(props.targets ?? {});
    const knownTargets = new Set(targetKeys);

    Object.entries(policies).forEach(([policyName, policyConfig]) => {
      const rawCedarStatement = readCedarFile(policyName, policyConfig.cedarFile);
      const cedarStatement = substituteCedarTokens(policyName, rawCedarStatement, () => ({
        gatewayArn: this.gateway.attrGatewayArn,
        targetName: targetKey => {
          if (!knownTargets.has(targetKey)) {
            throw new Error(
              `Policy "${policyName}" cedarFile uses {{target:${targetKey}}}, but gateway "${props.gatewayName}" ` +
                `has no target with that key. Known targets: ${targetKeys.length ? targetKeys.join(', ') : '(none)'}.`,
            );
          }
          return deriveGatewayTargetName(this.props.naming, targetKey);
        },
      }));

      const policy = new MdaaAgentcorePolicy(this, `policy-${policyName}`, {
        naming: this.props.naming,
        createParams: false,
        createOutputs: false,
        policyName,
        nameScope: props.gatewayName,
        policyEngineId: engine.attrPolicyEngineId,
        cedarStatement,
        enforcementMode: policyConfig.enforcementMode,
        description: policyConfig.description,
        validationMode: policyConfig.validationMode,
      });

      // Explicit edges: the engine/gateway ARN references already imply the first two, but the
      // targets are not referenced by the Cedar text (only their names are), so every target is
      // added explicitly - a policy must be created after the targets whose tools it names.
      policy.node.addDependency(engine);
      policy.node.addDependency(this.gateway);
      Object.values(this.targets).forEach(target => policy.node.addDependency(target));

      this.policies[policyName] = policy;
    });
    this.storePolicySSMParameters(props.gatewayName, engine);
  }

  /**
   * Builds one {@link MdaaAgentcoreGatewayTarget} (L2) per entry in `props.targets`, then grants the
   * gateway execution role scoped `lambda:InvokeFunction` on all Lambda target ARNs via one
   * consolidated managed policy (as in {@link grantInterceptorInvoke}, keeping the shared role under
   * the IAM attached-policy limit). The map key is both the child construct id and the resource id.
   * No-op when no targets.
   */
  private createTargets(props: BedrockAgentcoreGatewayProps, role: IRole): void {
    const targetEntries = Object.entries(props.targets ?? {});
    if (targetEntries.length === 0) {
      return;
    }

    // Fail fast on every target config before building any resource (the L2 re-validates).
    targetEntries.forEach(([targetName, targetConfig]) => validateTargetConfiguration(targetName, targetConfig));

    // Fail fast on keys that collapse to the same resource name: distinct keys get distinct construct
    // ids, but naming + sanitization can map two keys to one target name (e.g. `my_tool`/`my-tool`),
    // which would pass synth and fail at deploy with a ConflictException.
    this.assertUniqueTargetNames(targetEntries.map(([targetName]) => targetName));

    // One consolidated invoke policy for all Lambda target ARNs (deduped). Only Lambda targets need
    // an invoke grant, so collect ARNs only from targets with a Lambda tool source.
    const invokePolicy = this.grantTargetInvoke(
      role,
      targetEntries
        .map(([, targetConfig]) => targetConfig.targetConfiguration.lambda?.lambdaArn)
        .filter((arn): arn is string => arn !== undefined),
    );

    targetEntries.forEach(([targetName, targetConfig]) => {
      const target = new MdaaAgentcoreGatewayTarget(this, `gateway-target-${targetName}`, {
        naming: this.props.naming,
        createParams: this.props.createParams,
        createOutputs: this.props.createOutputs,
        targetName,
        targetConfig,
        gatewayIdentifier: this.gateway.attrGatewayIdentifier,
      });

      // Explicit dependency on the gateway resource so it is fully created before the service
      // synchronizes this target. No cycle: the gateway does not reference the target.
      target.node.addDependency(this.gateway);
      this.targets[targetName] = target;
      // The tool Lambda must be invocable by the role before the target is synchronized; the invoke
      // policy references the role, not the target, so add the edge explicitly.
      if (invokePolicy) {
        target.node.addDependency(invokePolicy);
      }
    });
  }

  /**
   * Throws if two target keys resolve to the same `AWS::BedrockAgentCore::GatewayTarget` name (via
   * the L2's {@link deriveGatewayTargetName}), naming the first colliding pair - turning a
   * deploy-time `ConflictException` into a clear synth-time error.
   */
  private assertUniqueTargetNames(targetNames: string[]): void {
    const derivedToKey = new Map<string, string>();
    targetNames.forEach(targetName => {
      const derived = deriveGatewayTargetName(this.props.naming, targetName);
      const existingKey = derivedToKey.get(derived);
      if (existingKey !== undefined) {
        throw new Error(
          `Gateway target names collide: keys "${existingKey}" and "${targetName}" both resolve to target name ` +
            `"${derived}". Target names must be unique within a gateway; rename one of the target keys.`,
        );
      }
      derivedToKey.set(derived, targetName);
    });
  }

  /**
   * Grants the gateway execution role scoped `lambda:InvokeFunction` on each target's tool Lambda
   * ARN via a single consolidated managed policy.
   *
   * @returns the invoke policy (so each target can depend on it), or undefined when no ARNs are given.
   */
  private grantTargetInvoke(role: IRole, lambdaArns: string[]): MdaaManagedPolicy | undefined {
    return this.buildScopedInvokePolicy(role, lambdaArns, {
      constructId: 'GatewayTargetInvokePolicy',
      policyNameSuffix: 'target',
      sid: 'GatewayInvokeTargetLambdas',
    });
  }

  /**
   * Builds the compliant gateway via the {@link MdaaAgentcoreGateway} L2, which enforces the
   * gateway-resource compliance invariants (CMK always present, authorizer restricted, MCP protocol,
   * name sanitized). Builds the CUSTOM_JWT authorizer configuration here; AWS_IAM carries none.
   *
   * @param wiring - The resolved role, key, authorizer type, interceptors (referencing their
   *   already-deployed functions by ARN) and policy engine attachment.
   */
  private createGateway(props: BedrockAgentcoreGatewayProps, wiring: GatewayWiring): MdaaAgentcoreGateway {
    const { authorizerType, roleArn, kmsKeyArn, interceptorArnConfigs, policyEngine } = wiring;
    // CUSTOM_JWT carries an authorizerConfiguration (built by the shared helper); AWS_IAM carries none.
    const authorizerConfiguration = props.authorizerConfiguration?.customJwt
      ? { customJwtAuthorizer: buildCustomJwtAuthorizer(props.authorizerConfiguration.customJwt) }
      : undefined;

    return new MdaaAgentcoreGateway(this, 'Gateway', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      gatewayName: props.gatewayName,
      roleArn,
      kmsKeyArn,
      authorizerType,
      authorizerConfiguration,
      protocolConfiguration: props.protocolConfiguration,
      description: props.description,
      exceptionLevel: props.exceptionLevel,
      interceptors: interceptorArnConfigs,
      // kmsKeyArn is an L3-only field (see GatewayPolicyEngineProperty) the L2's config shape
      // does not carry - pass down only what AWS::BedrockAgentCore::Gateway actually accepts.
      policyEngineConfiguration: policyEngine
        ? { policyEngineArn: policyEngine.policyEngineArn, mode: policyEngine.mode }
        : undefined,
    });
  }

  /**
   * Validates that each interceptor supplies exactly one Lambda source - inline `lambdaFunction` or
   * by-ref `lambdaArn`, never both and never neither. Runs fail-fast in the constructor.
   *
   * @throws Error if an interceptor sets both or neither of `lambdaFunction` / `lambdaArn`
   */
  private validateInterceptorLambdaSources(interceptors?: GatewayInterceptorConfigurationsProperty[]): void {
    (interceptors ?? []).forEach((interceptor, index) => {
      const hasInline = interceptor.lambdaFunction !== undefined;
      const hasArn = interceptor.lambdaArn !== undefined;
      if (hasInline === hasArn) {
        throw new Error(
          `Gateway interceptor at index ${index} must set exactly one of "lambdaFunction" (inline) or ` +
            `"lambdaArn" (by-ref); received ${hasInline ? 'both' : 'neither'}.`,
        );
      }
    });
  }

  /**
   * Resolves each interceptor to a concrete Lambda ARN (source enforced by
   * {@link validateInterceptorLambdaSources}):
   * - `lambdaFunction` (inline) - MDAA deploys it via the shared `LambdaFunctionL3Construct`,
   *   encrypted with the gateway CMK, and takes the deployed ARN; or
   * - `lambdaArn` (by-ref) - already deployed; MDAA wires the given ARN and deploys nothing.
   *
   * One shared `LambdaFunctionL3Construct` is created only if at least one inline interceptor exists.
   * Returns an empty list when there are no interceptors.
   *
   * @param kmsKeyArn - The gateway CMK ARN, used to encrypt the inline functions' environment and logs.
   */
  private buildInterceptorFunctions(
    props: BedrockAgentcoreGatewayProps,
    kmsKeyArn: string,
  ): InterceptorConfigurationsProperty[] {
    const interceptors = props.interceptors ?? [];
    if (interceptors.length === 0) {
      return [];
    }

    // Build only the inline interceptors; by-ref (lambdaArn) ones deploy nothing.
    const inlineFunctions = interceptors
      .map(interceptor => interceptor.lambdaFunction)
      .filter((fn): fn is FunctionProps => fn !== undefined);
    const functions =
      inlineFunctions.length > 0
        ? new LambdaFunctionL3Construct(this, 'gateway-interceptor-functions', {
            kmsArn: kmsKeyArn,
            roleHelper: this.props.roleHelper,
            naming: this.props.naming,
            functions: inlineFunctions,
            overrideScope: true,
          })
        : undefined;

    return interceptors.map((interceptor, index) => {
      // By-ref interceptor: use the supplied ARN directly.
      if (interceptor.lambdaArn) {
        return {
          interceptionPoints: interceptor.interceptionPoints,
          lambdaArn: interceptor.lambdaArn,
          passRequestHeaders: interceptor.passRequestHeaders,
        };
      }
      // Inline interceptor: resolve the just-deployed function's ARN by functionName.
      const lambdaFunction = interceptor.lambdaFunction;
      if (!lambdaFunction) {
        // Should not happen - validateInterceptorLambdaSources guarantees a source, and lambdaArn is unset here.
        throw new Error(`Gateway interceptor at index ${index} has neither a lambdaFunction nor a lambdaArn.`);
      }
      const functionName = lambdaFunction.functionName;
      const fn = functions?.functionsMap[functionName];
      if (!fn) {
        // Should not happen - built from the same config just above.
        throw new Error(`Interceptor function not found after build: ${functionName}`);
      }
      return {
        interceptionPoints: interceptor.interceptionPoints,
        lambdaArn: fn.functionArn,
        passRequestHeaders: interceptor.passRequestHeaders,
      };
    });
  }

  /**
   * Grants the gateway execution role scoped `lambda:InvokeFunction` on each interceptor function ARN.
   *
   * @returns the invoke policy (so the gateway can depend on it), or undefined when there are no
   *   interceptors.
   */
  private grantInterceptorInvoke(
    role: IRole,
    interceptorArnConfigs: InterceptorConfigurationsProperty[],
  ): MdaaManagedPolicy | undefined {
    return this.buildScopedInvokePolicy(
      role,
      interceptorArnConfigs.map(i => i.lambdaArn),
      {
        constructId: 'GatewayInterceptorInvokePolicy',
        policyNameSuffix: 'interceptor',
        sid: 'GatewayInvokeInterceptors',
      },
    );
  }

  /**
   * Builds a single consolidated customer-managed policy granting the gateway execution role scoped
   * `lambda:InvokeFunction` on the given Lambda ARNs (deduped, no wildcard). Shared by
   * {@link grantTargetInvoke} and {@link grantInterceptorInvoke}. Attached via `roles: [role]` so it
   * works for created or referenced roles.
   *
   * @param arns - Lambda function ARNs to scope the grant to (deduped internally).
   * @param opts.constructId - CDK construct id for the policy.
   * @param opts.policyNameSuffix - Suffix in `bedrock-agentcore-gateway-<suffix>-<gatewayName>`.
   * @param opts.sid - Policy-statement sid.
   * @returns the invoke policy (so callers can add an explicit dependency), or undefined when no ARNs
   *   are given.
   */
  private buildScopedInvokePolicy(
    role: IRole,
    arns: string[],
    opts: { constructId: string; policyNameSuffix: string; sid: string },
  ): MdaaManagedPolicy | undefined {
    const scopedArns = Array.from(new Set(arns));
    if (scopedArns.length === 0) {
      return undefined;
    }

    return new MdaaManagedPolicy(this, opts.constructId, {
      managedPolicyName: `bedrock-agentcore-gateway-${opts.policyNameSuffix}-${this.props.gatewayName}`,
      naming: this.props.naming,
      roles: [role],
      document: new PolicyDocument({
        statements: [
          new PolicyStatement({
            sid: opts.sid,
            effect: Effect.ALLOW,
            actions: ['lambda:InvokeFunction'],
            resources: scopedArns,
          }),
        ],
      }),
    });
  }

  /**
   * Resolves the gateway execution role to an {@link IRole}, then attaches its scoped
   * customer-managed execution permissions. The role is either:
   * - **referenced** - via `props.role` (an {@link MdaaRoleRef} resolvable by name, ARN, or id), so
   *   one role can be shared across resources (the bedrock-builder pattern); or
   * - **created** - an `MdaaRole` trusting `bedrock-agentcore.amazonaws.com`, scoped by
   *   aws:SourceAccount / aws:SourceArn to this gateway's ARN prefix.
   *
   * MDAA attaches only the scoped interceptor `lambda:InvokeFunction` (see
   * {@link grantInterceptorInvoke}), via `roles: [role]` so a referenced role is not mutated. KMS use
   * is granted on the key policy by the key's provisioner (the gateway is a pure key consumer), and
   * no `logs:*` is granted (the gateway uses vended log delivery, not the execution role).
   *
   * @returns the resolved role and its ARN
   */
  private createOrReferenceGatewayRole(
    props: BedrockAgentcoreGatewayProps,
    gatewayArnPattern: string,
  ): {
    role: IRole;
    roleArn: string;
  } {
    // Resolve to an IRole - reference an existing role, or create a scoped one.
    const role: IRole = props.role
      ? this.props.roleHelper
          .resolveRoleRefWithRefId(props.role, 'gateway-execution-role')
          .role('gateway-execution-role')
      : this.createGatewayRole(props, gatewayArnPattern);

    return { role, roleArn: role.roleArn };
  }

  /**
   * Builds the ARN pattern for this gateway, for use before the gateway resource exists (the
   * auto-created role's trust-policy `aws:SourceArn`, and the policy-engine access grant's
   * `AuthorizeAction`/`PartiallyAuthorizeActions` resource scope - both need a gateway ARN
   * matcher that does not depend on the not-yet-created `CfnGateway`).
   */
  private gatewayArnPattern(gatewayResourceName: string): string {
    const stack = Stack.of(this);
    return `arn:${stack.partition}:bedrock-agentcore:${stack.region}:${stack.account}:gateway/${gatewayResourceName}-*`;
  }

  /**
   * Creates the auto-managed gateway execution role: an `MdaaRole` trusting
   * `bedrock-agentcore.amazonaws.com`, scoped by `aws:SourceAccount` and an `aws:SourceArn` limited
   * to this gateway's ARN prefix (`gateway/<name>-*`).
   */
  private createGatewayRole(props: BedrockAgentcoreGatewayProps, gatewayArnPattern: string): MdaaRole {
    const stack = Stack.of(this);
    const trustPolicy = new ServicePrincipal('bedrock-agentcore.amazonaws.com', {
      conditions: {
        StringEquals: {
          'aws:SourceAccount': stack.account,
        },
        ArnLike: {
          'aws:SourceArn': gatewayArnPattern,
        },
      },
    });

    return new MdaaRole(this, 'GatewayRole', {
      naming: this.props.naming,
      roleName: `bedrock-agentcore-gateway-${props.gatewayName}`,
      assumedBy: trustPolicy,
      description: `IAM role for Bedrock AgentCore Gateway: ${props.gatewayName}`,
    });
  }

  /**
   * Builds the three statements the gateway execution role needs to evaluate Cedar policies
   * through an attached policy engine: `GetPolicyEngine` (scoped to the policy engine),
   * `AuthorizeAction`/`PartiallyAuthorizeActions` (scoped to the policy engine and this gateway),
   * and `kms:Decrypt` on the policy engine's own CMK (scoped via `kms:ViaService`). Missing the
   * first two does not merely lose observability - AgentCore denies every tool call by default once
   * a policy engine is attached, per
   * [AgentCore Gateway and Policy IAM Permissions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-permissions.html).
   * The KMS statement is a separate IAM-side grant from the permissions the Policy module's own
   * deploying principal needs at `CreatePolicyEngine` time (see
   * [Policy encryption](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-encryption.html)).
   * AWS documents that an inaccessible key makes decisions on its resources fail closed; the
   * grant is limited to `kms:Decrypt`.
   */
  private buildPolicyEngineAccessStatements(
    policyEngine: ResolvedPolicyEngineAttachment,
    gatewayArnPattern: string,
  ): PolicyStatement[] {
    const stack = Stack.of(this);
    return [
      new PolicyStatement({
        sid: 'GatewayGetPolicyEngine',
        effect: Effect.ALLOW,
        actions: ['bedrock-agentcore:GetPolicyEngine'],
        resources: [policyEngine.policyEngineArn],
      }),
      new PolicyStatement({
        sid: 'GatewayPolicyEngineAuthorization',
        effect: Effect.ALLOW,
        // gatewayArnPattern is a name-prefix wildcard, not this gateway's own resolved ARN - the
        // gateway resource does not exist yet when its own role's policy is built, so an exact
        // ARN would be a circular dependency. The pattern also matches any other gateway whose
        // name extends this one (e.g. `foo-*` also matches `foo-bar`), which is an accepted
        // over-grant, not a bug.
        actions: ['bedrock-agentcore:AuthorizeAction', 'bedrock-agentcore:PartiallyAuthorizeActions'],
        resources: [policyEngine.policyEngineArn, gatewayArnPattern],
      }),
      new PolicyStatement({
        sid: 'GatewayPolicyEngineKmsDecrypt',
        effect: Effect.ALLOW,
        actions: ['kms:Decrypt'],
        resources: [policyEngine.kmsKeyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `bedrock-agentcore.${stack.region}.amazonaws.com`,
          },
        },
      }),
    ];
  }

  /**
   * Grants the gateway execution role the policy-engine access statements built by
   * {@link buildPolicyEngineAccessStatements}, attached via `roles: [role]`. Only the dedicated
   * auto-created role reaches here: a referenced `role` is rejected alongside `policyEngine`. No-op when no policy engine is attached.
   *
   * @returns the grant policy (so the gateway can depend on it), or undefined when no policy
   *   engine is attached.
   */
  private grantPolicyEngineAccess(
    role: IRole,
    policyEngine: ResolvedPolicyEngineAttachment | undefined,
    gatewayArnPattern: string,
  ): MdaaManagedPolicy | undefined {
    if (!policyEngine) {
      return undefined;
    }

    const policy = new MdaaManagedPolicy(this, 'GatewayPolicyEngineAccessPolicy', {
      managedPolicyName: `bedrock-agentcore-gateway-policy-engine-${this.props.gatewayName}`,
      naming: this.props.naming,
      roles: [role],
      document: new PolicyDocument({
        statements: this.buildPolicyEngineAccessStatements(policyEngine, gatewayArnPattern),
      }),
    });
    MdaaNagSuppressions.addCodeResourceSuppressions(policy, [
      {
        id: 'AwsSolutions-IAM5',
        reason:
          'gatewayArnPattern is a wildcard by necessity: the gateway resource (and its random ID ' +
          'suffix) does not exist yet when its own execution role policy is synthesized, so the ' +
          "gateway's own ARN cannot be known or referenced here. This mirrors the identical " +
          'wildcard already accepted on the gateway trust policy condition in createGatewayRole. ' +
          'AuthorizeAction/PartiallyAuthorizeActions are themselves scoped to this gateway-ARN ' +
          'prefix, not a bare "*" - see AgentCore Gateway and Policy IAM Permissions ' +
          '(https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-permissions.html); ' +
          'resource-level support for these actions is listed in the IAM service authorization reference ' +
          '(https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrockagentcore.html).',
        appliesTo: [{ regex: String.raw`/^Resource::arn:.+:bedrock-agentcore:.+:gateway\/.+-\*$/` }],
      },
    ]);
    return policy;
  }

  /**
   * Provisions the CMK-encrypted CloudWatch Logs vended log-delivery pipeline that captures gateway
   * audit logs (audit-by-default). The AgentCore service configures no log destination for a gateway
   * on its own, so this construct actively provisions the pipeline (destination log group + delivery
   * source on the gateway ARN -> destination -> delivery) via the shared
   * {@link createMdaaVendedLogDelivery} helper.
   *
   * The destination log group always masks PII on ingestion (built-in identifier floor, same as the
   * Runtime module's own logs) - this log can carry tool call arguments, which may contain sensitive
   * data.
   *
   * Adds no KMS grants (the gateway is a pure key consumer; the key's provisioner owns the at-rest
   * and `delivery.logs.amazonaws.com` grants). No-op when `logDelivery.enabled` is `false`. Must run
   * after the gateway (the delivery source references `this.gateway.attrGatewayArn`).
   */
  private createLogDelivery(props: BedrockAgentcoreGatewayProps): void {
    if (props.logDelivery?.enabled === false) {
      return;
    }

    // The path prefix mirrors the AWS-documented gateway default form; the helper's MdaaLogGroup
    // appends the MDAA-named segment. Retention defaults to indefinite when logRetentionDays is omitted.
    createMdaaVendedLogDelivery(this, {
      encryptionKey: this.gatewayKmsKey,
      logGroupNamePathPrefix: '/aws/vendedlogs/bedrock-agentcore/gateway/APPLICATION_LOGS/',
      resourceName: props.gatewayName,
      resourceArn: this.gateway.attrGatewayArn,
      logType: 'APPLICATION_LOGS',
      retention: props.logDelivery?.logRetentionDays,
      naming: this.props.naming,
      // Already inside this per-gateway scope, so use `gateway-` to match the sibling
      // `gateway-target-*` / `gateway-interceptor-functions` ids.
      idPrefix: 'gateway-',
      dataProtection: {
        policyName: 'bedrock-agentcore-gateway-data-protection',
        additionalIdentifiers: props.logDelivery?.dataProtection?.additionalIdentifiers,
      },
    });
  }

  /**
   * Publishes the SSM parameters / outputs for the inline policy engine and each of its policies,
   * scoped under the gateway (`gateway/<gateway>/policy-engine-arn`, `-id`, and
   * `gateway/<gateway>/policy/<key>/arn`, `/id`) so two gateways in one module cannot collide on a
   * policy key.
   */
  private storePolicySSMParameters(gatewayName: string, engine: MdaaAgentcorePolicyEngine): void {
    const publish = (resourceId: string, name: string, value: string): void => {
      new MdaaParamAndOutput(this, {
        resourceType: 'gateway',
        resourceId,
        name,
        value,
        ...this.props,
      });
    };
    publish(gatewayName, 'policy-engine-arn', engine.attrPolicyEngineArn);
    publish(gatewayName, 'policy-engine-id', engine.attrPolicyEngineId);
    Object.entries(this.policies).forEach(([policyName, policy]) => {
      publish(`${gatewayName}/policy/${policyName}`, 'arn', policy.attrPolicyArn);
      publish(`${gatewayName}/policy/${policyName}`, 'id', policy.attrPolicyId);
    });
  }

  /**
   * Publishes the SSM parameters / outputs owned by this construct: the execution role ARN and the
   * KMS key ARN. The gateway's own attributes (arn / id / url) are published by the
   * {@link MdaaAgentcoreGateway} L2.
   */
  private storeSSMParameters(gatewayName: string, roleArn: string): void {
    const outputs: { name: string; value: string }[] = [
      { name: 'role-arn', value: roleArn },
      { name: 'kms-key-arn', value: this.gatewayKmsKey.keyArn },
    ];

    outputs.forEach(output => {
      new MdaaParamAndOutput(this, {
        resourceType: 'gateway',
        resourceId: gatewayName,
        name: output.name,
        value: output.value,
        ...this.props,
      });
    });
  }
}
