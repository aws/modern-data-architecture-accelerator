/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaNagSuppressions, MdaaParamAndOutput } from '@aws-mdaa/construct';
import { MdaaRole } from '@aws-mdaa/iam-constructs';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { ITopic, Topic } from 'aws-cdk-lib/aws-sns';
import { Annotations, aws_bedrockagentcore as bedrockagentcore, aws_xray as xray, Stack } from 'aws-cdk-lib';
import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { MdaaResourceType } from '@aws-mdaa/naming';
import {
  AGENTCORE_RUNTIME_ARN_REQUEST_PARAMETER,
  AGENTCORE_RUNTIME_ERROR_METRICS,
  AGENTCORE_RUNTIME_ID_REQUEST_PARAMETER,
  AgentcoreCognitoAuth,
  buildAgentCoreEnvironmentVariables,
  buildDataProtectionPolicy,
  CognitoAuthProperty,
  createAgentCoreAlarms,
  createAgentCoreEndpointResourcePolicy,
  createAgentCoreEventBridgeRules,
  createAgentCoreLogProtection,
  createAgentCoreResourcePolicy,
  createAgentcoreCognitoAuth,
  DataProtectionProperty,
  GUARDRAIL_PROFILE_WILDCARD_REASON,
  parseEcrRepositoryArn,
  spanDestinationEnabled,
  validateLogRetentionDays,
  warnOnSpanDestinationOptOut,
} from '@aws-mdaa/agentcore-shared';
import { DockerImageAsset, Platform } from 'aws-cdk-lib/aws-ecr-assets';
import { Effect, ManagedPolicy, PolicyDocument, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { ResourcePolicy } from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import {
  AutoContainDeniedCallsSignal,
  resolveAutoContainEventSources,
  resolveAutoContainGuardDutyMinSeverity,
  RuntimeAutoContainment,
  validateAutoContainAlarms,
  validateAutoContainApprovers,
  validateAutoContainMinApprovals,
  validateAutoContainPolicyOverlap,
  validateAutoContainRegion,
  validateAutoContainSignals,
} from './auto-containment';
import {
  AGENTCORE_DEFAULT_MAX_LIFETIME_SECONDS,
  AutoContainProperty,
  ContainmentProperty,
  MANAGED_POLICIES_PER_ROLE_QUOTA_CONTEXT_KEY,
  resolveManagedPoliciesPerRoleQuota,
  RuntimeContainment,
  validateManagedPolicyHeadroom,
} from './containment';
import {
  buildGuardrailEnvironmentVariables,
  buildRuntimeGuardrailStatements,
  RuntimeGuardrailProperty,
  validateRuntimeGuardrail,
} from './guardrail';
import { RuntimeResourcePolicyProperty, validateRuntimeResourcePolicy } from './invoke-principals';
import { createAgentCoreVpcEndpoint, VpcEndpointProperty } from './vpc-endpoint';
import {
  buildAuthorizerConfiguration,
  buildLifecycleConfiguration,
  buildNetworkConfiguration,
  buildRequestHeaderConfiguration,
  extractCustomPolicyStatements,
  resolveJwtAuthorizerConfig,
  sanitizeBedrockAgentcoreName,
  validateJwtAuthorizerIdpSource,
} from './utils';

/**
 * Docker container configuration for Bedrock AgentCore Runtime deployment.
 * Specify either a pre-built ECR image (containerUri) or build from source (codePath).
 *
 * Use cases: Pre-built ECR image deployment, custom runtime development from source, platform-specific builds
 *
 * AWS: Bedrock AgentCore Runtime container configuration
 *
 * Validation: Must specify either containerUri or codePath (mutually exclusive); platform defaults to linux/arm64
 */
export interface ContainerConfigurationProperty {
  /**
   * Pre-built container image URI from ECR.
   * Mutually exclusive with codePath.
   *
   * Use cases: Pre-built image deployment, ECR image reference, image reuse
   *
   * AWS: ECR container image URI
   *
   * Validation: Optional; String; valid ECR image URI; mutually exclusive with codePath
   **/
  readonly containerUri?: string;
  /**
   * Local directory path containing Dockerfile and agent code for building the container image.
   * Mutually exclusive with containerUri.
   *
   * Use cases: Custom runtime development, local image building, source code deployment
   *
   * AWS: Docker image build source for Bedrock AgentCore Runtime
   *
   * Validation: Optional; String; valid directory path with Dockerfile; mutually exclusive with containerUri
   **/
  readonly codePath?: string;
  /**
   * Target platform architecture for Docker image builds.
   *
   * Use cases: ARM64 optimization, multi-architecture support, platform-specific builds
   *
   * AWS: Docker platform for Bedrock AgentCore Runtime container
   *
   * Validation: Optional; String; linux/arm64 or linux/amd64
   * @default linux/arm64
   **/
  readonly platform?: string;
}

/**
 * Agent runtime artifact defining the container deployment for Bedrock AgentCore Runtime.
 *
 * Use cases: Runtime artifact configuration, container deployment, agent runtime packaging
 *
 * AWS: Bedrock AgentCore Runtime artifact
 *
 * Validation: containerConfiguration is required
 */
export interface AgentRuntimeArtifactProperty {
  /**
   * Container configuration for the agent runtime Docker image.
   *
   * Use cases: Container deployment, Docker image configuration, runtime packaging
   *
   * AWS: Bedrock AgentCore Runtime container configuration
   *
   * Validation: Required; ContainerConfigurationProperty; must specify containerUri or codePath
   **/
  readonly containerConfiguration: ContainerConfigurationProperty;
}

/**
 * VPC network configuration for Bedrock AgentCore Runtime deployment.
 * MDAA enforces VPC mode for all runtimes to ensure network isolation and security.
 *
 * Use cases: VPC deployment, network isolation, private subnet usage, security configuration
 *
 * AWS: Bedrock AgentCore Runtime VPC network configuration
 *
 * Validation: Both securityGroups and subnets required with 1-16 items each
 */
export interface NetworkConfigurationProperty {
  /**
   * VPC ID for the network where the runtime is deployed.
   * Required when `enforceVpcOnly` is enabled, to generate the resource-based policy
   * restricting invocations to this VPC.
   *
   * Use cases: VPC-only enforcement for JWT callers, network boundary identification
   *
   * AWS: VPC ID for resource-based policy condition
   *
   * Validation: Optional; String; required when enforceVpcOnly is true
   **/
  readonly vpcId?: string;
  /**
   * Security group IDs controlling inbound/outbound traffic for runtime instances.
   *
   * Use cases: Network access control, traffic filtering, security boundaries
   *
   * AWS: VPC security groups for Bedrock AgentCore Runtime
   *
   * Validation: Required; String[]; 1-16 security group IDs
   **/
  readonly securityGroups: string[];
  /**
   * Subnet IDs for runtime instance placement enabling multi-AZ deployment.
   *
   * Use cases: Multi-AZ deployment, network isolation, high availability
   *
   * AWS: VPC subnets for Bedrock AgentCore Runtime
   *
   * Validation: Required; String[]; 1-16 subnet IDs
   **/
  readonly subnets: string[];
  /**
   * Optional MDAA-managed creation of the AgentCore interface VPC endpoint
   * (com.amazonaws.{region}.bedrock-agentcore) in this VPC. Presence of this
   * block opts in to endpoint creation (an empty object accepts all defaults);
   * omitting it means no endpoint is created. The endpoint gives VPC-resident
   * callers a private invocation path and produces the aws:SourceVpc request
   * context that enforceVpcOnly's resource policy requires - without it, an
   * enforceVpcOnly runtime cannot be invoked at all.
   *
   * Creation is opt-in (interface endpoints carry hourly/per-GB costs). If the
   * VPC already has a bedrock-agentcore endpoint (e.g., created by LZA or a
   * central networking team), omit this block - only one endpoint with Private
   * DNS is allowed per service per VPC, and a second one will fail to deploy.
   *
   * Use cases: Private invocation path, enforceVpcOnly support, no-NAT environments
   *
   * AWS: Interface VPC endpoint with Private DNS, endpoint policy, and security group
   *
   * Validation: Optional; VpcEndpointProperty; requires vpcId when present
   **/
  readonly vpcEndpoint?: VpcEndpointProperty;
}

/**
 * Lifecycle configuration for Bedrock AgentCore Runtime session management.
 * Controls idle timeout and maximum session lifetime for runtime instances.
 *
 * Use cases: Session management, resource optimization, timeout configuration, cost control
 *
 * AWS: Bedrock AgentCore Runtime lifecycle configuration
 *
 * Validation: Both values must be between 60 and 28800 seconds if provided
 */
export interface LifecycleConfigurationProperty {
  /**
   * Idle session timeout in seconds before automatic termination.
   *
   * Use cases: Idle timeout, resource optimization, session cleanup, cost control
   *
   * AWS: Bedrock AgentCore Runtime idle session timeout
   *
   * Validation: Optional; Number; 60-28800 seconds
   **/
  readonly idleRuntimeSessionTimeout?: number;
  /**
   * Maximum session lifetime in seconds before forced termination regardless of activity.
   *
   * Use cases: Maximum lifetime enforcement, resource limits, session boundaries
   *
   * AWS: Bedrock AgentCore Runtime maximum lifetime
   *
   * Validation: Optional; Number; 60-28800 seconds
   **/
  readonly maxLifetime?: number;
}

/**
 * Custom JWT authorizer configuration for token-based authentication via OIDC.
 *
 * Exactly one of `discoveryUrl` or `cognito` must be specified — they are the two ways
 * of naming the identity provider, differing only in who provisions it. Supply
 * `discoveryUrl` for an IdP you already run, or `cognito` to have MDAA create and
 * configure one.
 *
 * On the `discoveryUrl` path at least one of `allowedAudience` or `allowedClients` is also
 * required; the `cognito` path supplies one (the created app client as `allowedAudience`).
 *
 * Use cases: JWT authentication, OIDC integration, token validation, identity provider connection
 *
 * AWS: Bedrock AgentCore Runtime JWT authorizer
 *
 * Validation: exactly one of discoveryUrl or cognito; discoveryUrl must end with /.well-known/openid-configuration;
 * at least one of allowedAudience or allowedClients on the discoveryUrl path
 */
export interface CustomJwtAuthorizerProperty {
  /**
   * OIDC discovery URL for JWT token validation, for an identity provider you already
   * run (Cognito, Okta, Entra ID, ...). Mutually exclusive with `cognito`.
   *
   * Use cases: OIDC integration, token validation, identity provider connection
   *
   * AWS: OIDC discovery URL for JWT validation
   *
   * Validation: Required unless cognito is specified; String; must end with /.well-known/openid-configuration
   **/
  readonly discoveryUrl?: string;
  /**
   * Opts in to an MDAA-created Cognito user pool as the identity provider, instead of
   * supplying `discoveryUrl` for one you already run. Mutually exclusive with
   * `discoveryUrl`; an empty object accepts all defaults.
   *
   * MDAA composes the discovery URL from the created pool and adds the created app
   * client to `allowedAudience`, so neither needs to be supplied. Callers on this path
   * present the **ID token**, which is why `allowedClients` is not set for them.
   *
   * Use cases: Deploying an IdP alongside the runtime, agentic-workload token hardening
   *
   * AWS: Amazon Cognito user pool + app client fronting CUSTOM_JWT inbound auth
   *
   * Validation: Optional; CognitoAuthProperty; mutually exclusive with discoveryUrl
   **/
  readonly cognito?: CognitoAuthProperty;
  /**
   * Allowed audience values for JWT token validation. Use for ID tokens, and for access tokens
   * from IdPs that set `aud`.
   *
   * On the `cognito` path MDAA always adds the app client it creates, so values set here
   * are additional accepted audiences rather than a replacement.
   *
   * Use cases: Audience validation, client filtering, access restriction
   *
   * AWS: JWT audience claim validation
   *
   * Validation: Optional; String[]; validates against aud claim; on the discoveryUrl path at least
   * one of allowedAudience / allowedClients required (empty list = unset); entries non-blank
   **/
  readonly allowedAudience?: string[];
  /**
   * Allowed client IDs for JWT token validation. Use for Cognito access tokens, which carry the
   * app client in `client_id` and have no `aud` claim.
   *
   * Only valid on the `discoveryUrl` path. Combining it with `cognito` is rejected at
   * synth: AgentCore validates every claim filter configured, and MDAA sets
   * `allowedAudience` to the app client it creates — Cognito puts that ID in the ID token's
   * `aud` but the access token's `client_id`, so no token would satisfy both filters and
   * every caller would be rejected.
   *
   * Use cases: Client ID validation, application filtering, access control
   *
   * AWS: JWT client_id claim validation
   *
   * Validation: Optional; String[]; validates against client_id claim; on the discoveryUrl path at
   * least one of allowedAudience / allowedClients required (empty list = unset); entries non-blank
   **/
  readonly allowedClients?: string[];
}

/**
 * Authorizer configuration for Bedrock AgentCore Runtime access control.
 *
 * Use cases: Access control, JWT authentication, authorization, identity validation
 *
 * AWS: Bedrock AgentCore Runtime authorizer
 *
 * Validation: customJwtAuthorizer must be valid CustomJwtAuthorizerProperty if provided
 */
export interface AuthorizerConfigurationProperty {
  /**
   * Custom JWT authorizer for token-based authentication via OIDC.
   *
   * Use cases: JWT authentication, token validation, OIDC integration
   *
   * AWS: Custom JWT authorizer for Bedrock AgentCore Runtime
   *
   * Validation: Optional; CustomJwtAuthorizerProperty
   **/
  readonly customJwtAuthorizer?: CustomJwtAuthorizerProperty;
  /**
   * @deprecated Use customJwtAuthorizer instead. This property is maintained for backward compatibility.
   **/
  readonly jwtAuthorizer?: CustomJwtAuthorizerProperty;
}

/**
 * Request header configuration for HTTP header forwarding to agent runtime instances.
 *
 * Use cases: Header forwarding, custom request context, header passthrough
 *
 * AWS: Bedrock AgentCore Runtime request header configuration
 *
 * Validation: requestHeaderAllowlist must contain 1-20 header names if provided
 */
export interface RequestHeaderConfigurationProperty {
  /**
   * HTTP header names to forward to the agent runtime.
   *
   * Use cases: Header forwarding, request context, custom headers
   *
   * AWS: HTTP header allowlist for Bedrock AgentCore Runtime
   *
   * Validation: Optional; String[]; 1-20 header names
   **/
  readonly requestHeaderAllowlist?: string[];
  /**
   * @deprecated Use requestHeaderAllowlist instead. This property is maintained for backward compatibility.
   **/
  readonly allowedHeaders?: string[];
}

/**
 * IAM policy statement for inline policy documents.
 * Represents a single statement with effect, actions, resources, and optional conditions.
 *
 * Use cases: Permission definition, access control rules, resource permissions
 *
 * AWS: IAM policy statement
 *
 * Validation: Effect must be Allow or Deny; Action and Resource required
 */
export interface PolicyStatementProperty {
  /**
   * Statement identifier for the policy statement.
   *
   * Use cases: Statement identification, policy organization
   *
   * AWS: IAM policy statement ID
   *
   * Validation: Optional; String
   **/
  /** @jsii ignore */
  readonly Sid?: string;
  /**
   * Whether to allow or deny the specified actions.
   *
   * Use cases: Access control, permission definition
   *
   * AWS: IAM policy statement effect
   *
   * Validation: Required; 'Allow' or 'Deny'
   **/
  /** @jsii ignore */
  readonly Effect: 'Allow' | 'Deny';
  /**
   * AWS service actions allowed or denied by this statement.
   *
   * Use cases: Action definition, service operations, permission scope
   *
   * AWS: IAM policy statement actions
   *
   * Validation: Required; String or String[]
   **/
  /** @jsii ignore */
  readonly Action: string | string[];
  /**
   * AWS resources to which the actions apply.
   *
   * Use cases: Resource scope, permission boundaries, resource targeting
   *
   * AWS: IAM policy statement resources
   *
   * Validation: Required; String (ARN) or String[]
   **/
  /** @jsii ignore */
  readonly Resource: string | string[];
  /**
   * Conditions under which the statement is in effect: a map of condition operator to a map of
   * condition key to value, for example `StringEquals: { 'aws:ResourceAccount': '123456789012' }`.
   * Values may be strings, lists of strings, booleans or numbers, so `Bool: { 'aws:SecureTransport': true }`
   * works unquoted.
   *
   * Use cases: Scoping a grant to one account or VPC endpoint; Requiring TLS; Limiting a key to one service
   * with `kms:ViaService`
   *
   * AWS: IAM policy statement Condition element
   *
   * Validation: Optional; map of condition operator to a map of condition key to a string, string list, boolean or number
   *
   * @jsii ignore
   **/
  readonly Condition?: { [operator: string]: { [key: string]: string | string[] | boolean | number } };
}

/**
 * IAM policy document structure for inline policies.
 *
 * Use cases: Inline policy definition, permission documents
 *
 * AWS: IAM policy document
 *
 * Validation: Statement array required with at least one PolicyStatementProperty
 */
export interface PolicyDocumentProperty {
  /**
   * Array of policy statements defining permissions.
   *
   * Use cases: Policy statements, permission definitions, access control rules
   *
   * AWS: IAM policy document statements
   *
   * Validation: Required; PolicyStatementProperty[]
   **/
  /** @jsii ignore */
  readonly Statement: PolicyStatementProperty[];
}

/**
 * IAM policy configuration for the runtime execution role.
 * Supports managed policy ARNs or inline policy documents (mutually exclusive).
 *
 * Use cases: Custom permissions, managed policy attachment, inline policy definition
 *
 * AWS: IAM policies for Bedrock AgentCore Runtime execution role
 *
 * Validation: Must specify either policyArn or policyDocument (mutually exclusive)
 */
export interface PolicyProperty {
  /**
   * ARN of an existing managed policy to attach to the runtime role.
   *
   * Use cases: Managed policy attachment, standardized permissions, policy reuse
   *
   * AWS: IAM managed policy ARN
   *
   * Validation: Optional; String; valid IAM policy ARN; mutually exclusive with policyDocument
   **/
  readonly policyArn?: string;
  /**
   * Inline policy document for custom permissions on the runtime role.
   *
   * Use cases: Custom permissions, inline policies, granular access control
   *
   * AWS: IAM inline policy document
   *
   * Validation: Optional; PolicyDocumentProperty; mutually exclusive with policyArn
   **/
  readonly policyDocument?: PolicyDocumentProperty;
}

/**
 * Runtime endpoint configuration for invoking the agent runtime via Bedrock AgentCore API.
 *
 * Use cases: Runtime invocation, API access, endpoint management
 *
 * AWS: Bedrock AgentCore Runtime endpoint
 *
 * Validation: name must match ^[a-zA-Z][a-zA-Z0-9_]{0,47}$ if provided
 */
export interface RuntimeEndpointProperty {
  /**
   * Endpoint name for API access identification.
   *
   * Use cases: Endpoint naming, API identification, runtime access
   *
   * AWS: Bedrock AgentCore Runtime endpoint name
   *
   * Validation: Optional; String; alphanumeric and underscores; max 48 chars
   **/
  readonly name?: string;
  /**
   * Description of the runtime endpoint.
   *
   * Use cases: Endpoint documentation, operational clarity
   *
   * AWS: Bedrock AgentCore Runtime endpoint description
   *
   * Validation: Optional; String
   **/
  readonly description?: string;
  /**
   * Specific agent runtime version for the endpoint. Omit to have the endpoint follow the runtime's
   * current version, advancing with each deploy that creates a new version.
   *
   * Use cases: Version control, version-specific access, deployment control
   *
   * AWS: Bedrock AgentCore Runtime version
   *
   * Validation: Optional; String; matches `^([1-9][0-9]{0,4})$`
   **/
  readonly agentRuntimeVersion?: string;
}

// AgentRuntimeName and RuntimeEndpoint EndpointName CFN pattern is `^[a-zA-Z][a-zA-Z0-9_]{0,47}$`
// (max 48 chars). Passed to sanitizeBedrockAgentcoreName so the limit is enforced after any
// leading-letter prefix is prepended.
const MAX_RUNTIME_NAME_LENGTH = 48;
const MAX_RUNTIME_ENDPOINT_NAME_LENGTH = 48;

// The always-on PII data-protection floor and its policy builder are shared with the Harness L3
// construct via @aws-mdaa/agentcore-shared. Re-exported here so this package's public API
// (DataProtectionProperty) is unchanged.
export { DataProtectionProperty } from '@aws-mdaa/agentcore-shared';

/**
 * Optional CloudWatch Alarms configuration for the runtime.
 *
 * When this block is present, MDAA creates CloudWatch alarms on the AgentCore
 * service operational metrics (namespace `AWS/Bedrock-AgentCore`) and notifies
 * an SNS topic on alarm. The presence of the block enables alarms - there is no
 * separate `enabled` flag (consistent with the rest of the module config).
 *
 * Provide a notification target via exactly one of `notificationTopicArn`
 * (reference an existing topic) or `createNotificationTopic: true` (have MDAA
 * create a CMK-encrypted topic, reusing the module's log-group KMS key). At
 * least one threshold (`errorRateThreshold` and/or `throttleCountThreshold`)
 * must be supplied.
 *
 * Use cases: production incident detection, error-rate and throttle alerting,
 * auth-failure burst detection (via the error-rate alarm)
 *
 * AWS: CloudWatch Alarms on AWS/Bedrock-AgentCore metrics + SNS notification
 *
 * Validation: requires a notification target and at least one threshold
 */
export interface AlarmsConfiguration {
  /**
   * Error-rate alarm threshold as a percentage of invocations over the
   * evaluation period (e.g. 10 = alarm when TotalErrors/Invocations > 10%).
   * Implemented as a CloudWatch metric-math alarm over the `TotalErrors` and
   * `Invocations` metrics. Omit to skip the error-rate alarm.
   *
   * Use cases: error-rate spike detection, prompt-injection/model-drift signals
   *
   * AWS: CloudWatch metric-math alarm (100 * TotalErrors / Invocations)
   *
   * Validation: Optional; Number; percentage (0-100)
   **/
  readonly errorRateThreshold?: number;
  /**
   * Throttle-count alarm threshold (sum of the `Throttles` metric over the
   * evaluation period). Omit to skip the throttle alarm.
   *
   * Use cases: throttle/quota-exhaustion detection, abuse/runaway-agent signals
   *
   * AWS: CloudWatch alarm on the Throttles metric (Sum)
   *
   * Validation: Optional; Number
   **/
  readonly throttleCountThreshold?: number;
  /**
   * ARN of an existing SNS topic to notify on alarm. Mutually exclusive with
   * `createNotificationTopic`.
   *
   * MDAA cannot verify or modify a topic it did not create, so the topic's
   * configuration is your responsibility: it should be encrypted with a
   * customer-managed KMS key so alarm notifications are protected at rest, must
   * allow the `cloudwatch.amazonaws.com` service principal to `sns:Publish` (and to
   * use that key), and needs at least one subscriber or notifications are accepted
   * and discarded. MDAA emits a synth-time warning restating this. Use
   * `createNotificationTopic: true` instead to get a CMK-encrypted topic MDAA
   * manages for you.
   *
   * Use cases: routing alarms to an existing notification/incident topic
   *
   * AWS: SNS topic ARN used as the CloudWatch alarm action
   *
   * Validation: Optional; String; valid SNS topic ARN; mutually exclusive with createNotificationTopic
   **/
  readonly notificationTopicArn?: string;
  /**
   * When true, MDAA creates a CMK-encrypted SNS topic for alarm notifications
   * (reusing the module's log-group KMS key) and exports its ARN to SSM.
   * Mutually exclusive with `notificationTopicArn`.
   *
   * Use cases: self-contained alerting without a pre-existing topic
   *
   * AWS: MDAA-created CMK-encrypted SNS topic
   *
   * Validation: Optional; Boolean; mutually exclusive with notificationTopicArn
   **/
  readonly createNotificationTopic?: boolean;
  /**
   * Email addresses subscribed to the module-created notification topic. Each
   * address receives an SNS confirmation request and must confirm before delivery
   * begins.
   *
   * Strongly recommended whenever `createNotificationTopic` is true: this topic is
   * the sole delivery path for both the CloudWatch alarms and the EventBridge rules
   * from `eventBridgeAlerts`. With no subscriber, every alarm and every rule
   * publishes into a topic nobody receives - the alerting deploys cleanly and is
   * silently inert. MDAA emits a synth-time warning in that case.
   *
   * Only valid with `createNotificationTopic`. Combining this with
   * `notificationTopicArn` fails at synth: MDAA does not modify a topic it did not
   * create, and the deploying role would not hold `sns:Subscribe` on an
   * externally-owned one. Subscribe on the owning side instead.
   *
   * Use cases: operator paging, routing alarms to a team distribution list
   *
   * AWS: SNS email subscriptions on the created topic
   *
   * Validation: Optional; String[]; valid email addresses; mutually exclusive with notificationTopicArn
   **/
  readonly notificationEmails?: string[];
  /**
   * CloudWatch namespace for the service metrics. Defaults to the AgentCore
   * service namespace. Override only if the published namespace differs in your
   * account/region.
   *
   * Use cases: correcting a namespace mismatch without a code change
   *
   * AWS: CloudWatch metric namespace
   *
   * Validation: Optional; String
   * @default AWS/Bedrock-AgentCore
   **/
  readonly metricNamespace?: string;
  /**
   * Dimensions scoping the metrics to this specific runtime. Leave unset - the
   * module scopes the alarms to this runtime automatically using the `Resource`
   * dimension the AgentCore service publishes (whose value is the runtime ARN).
   * Setting this replaces that default entirely, and a dimension the service
   * does not publish yields alarms that never fire.
   *
   * Use cases: correcting a service-side change to the published dimension
   *
   * AWS: CloudWatch metric dimensions
   *
   * Validation: Optional; map of dimension name to value
   * @default { Resource: <runtime ARN> }
   **/
  readonly dimensions?: { [key: string]: string };
  /**
   * Evaluation period in seconds. Must be 1, 5, 10, 30, or a multiple of 60;
   * CloudWatch rejects other values.
   *
   * Use cases: tuning alarm sensitivity vs. noise
   *
   * AWS: CloudWatch alarm period
   *
   * Validation: Optional; Number; 1, 5, 10, 30, or a multiple of 60 seconds
   * @default 300
   **/
  readonly periodSeconds?: number;
  /**
   * Number of evaluation periods over which the metric is compared to the
   * threshold.
   *
   * Use cases: requiring sustained breaches before alarming
   *
   * AWS: CloudWatch alarm evaluation periods
   *
   * Validation: Optional; Number
   * @default 1
   **/
  readonly evaluationPeriods?: number;
  /**
   * Number of breaching datapoints within `evaluationPeriods` required to move
   * the alarm to ALARM (an "M of N" alarm). Defaults to `evaluationPeriods`, so
   * every period must breach. On low-traffic runtimes a single 5-minute period
   * containing one error out of one invocation is a 100% error rate, so consider
   * raising `evaluationPeriods` and setting this lower to suppress noise.
   *
   * Use cases: reducing false positives on low-traffic runtimes
   *
   * AWS: CloudWatch alarm datapointsToAlarm
   *
   * Validation: Optional; Number; must not exceed evaluationPeriods
   * @default evaluationPeriods
   **/
  readonly datapointsToAlarm?: number;
}

/**
 * A single EventBridge alerting rule for the runtime.
 *
 * MDAA owns every structural field of the generated event pattern - the `source`,
 * `detail-type` (`AWS API Call via CloudTrail`), `eventSource`, and the scoping to
 * this runtime. Configuration supplies only which events to match, via
 * `errorCodes` and/or `eventNames`. A raw `pattern` passthrough is deliberately not
 * exposed: a hand-written pattern that matches nothing deploys cleanly and never
 * fires, which is worse than no alerting because it reads as covered.
 *
 * Use cases: auth-failure detection, out-of-band configuration-change detection
 *
 * AWS: EventBridge rule on AgentCore CloudTrail events, targeting SNS
 *
 * Validation: requires at least one of errorCodes or eventNames
 */
export interface EventBridgeRuleConfiguration {
  /**
   * Human-readable description of what the rule detects. Shown in the EventBridge
   * console and included in the notification message.
   *
   * Use cases: rule documentation, operational clarity in alerts
   *
   * AWS: EventBridge rule description
   *
   * Validation: Optional; String
   **/
  readonly description?: string;
  /**
   * CloudTrail `errorCode` values to alert on (e.g. `AccessDenied`,
   * `UnauthorizedException`). The rule fires when any one of them matches.
   *
   * These are CloudTrail `errorCode` values, NOT the SDK exception names. An IAM
   * authorization failure returns `AccessDeniedException` to the caller but is
   * recorded by CloudTrail as plain `AccessDenied` - verified against real trail
   * records, where every authorization denial across 12 services used the
   * unsuffixed form. Configuring `AccessDeniedException` yields a rule that deploys
   * cleanly and never fires.
   *
   * Service-specific API errors do keep the suffix (`ResourceNotFoundException`,
   * `ValidationException`), so the split is between IAM's normalized denial and a
   * service's own errors. Confirm any code against a real trail record.
   *
   * Note that setting both `errorCodes` and `eventNames` ANDs them: the rule then
   * matches only calls to one of those APIs that failed with one of those codes.
   *
   * Use cases: repeated auth failures, credential-stuffing detection
   *
   * AWS: EventBridge `detail.errorCode` pattern match
   *
   * Validation: Optional; String[]; at least one of errorCodes or eventNames required
   **/
  readonly errorCodes?: string[];
  /**
   * AgentCore API names (CloudTrail `eventName`) to alert on (e.g.
   * `UpdateAgentRuntime`, `DeleteAgentRuntime`). The rule fires when any one of them
   * matches.
   *
   * Use cases: out-of-band configuration changes made outside IaC
   *
   * AWS: EventBridge `detail.eventName` pattern match
   *
   * Validation: Optional; String[]; at least one of errorCodes or eventNames required
   **/
  readonly eventNames?: string[];
  /**
   * ARN of an existing, customer-supplied Lambda function to invoke in addition to
   * the SNS notification, for site-specific remediation. MDAA does not create this
   * function. To contain the agent itself, target the module's `contain` runbook
   * instead (see `containment`), which denies the execution role without custom code.
   *
   * The rule grants EventBridge `lambda:InvokeFunction` on a same-account target. A
   * cross-account function must grant that permission on its own side.
   *
   * Use cases: site-specific auto-remediation alongside the containment runbooks
   *
   * AWS: EventBridge Lambda target with invoke permission
   *
   * Validation: Optional; String; valid Lambda function ARN in this account
   **/
  readonly targetLambdaArn?: string;
}

/**
 * Optional EventBridge alerting configuration for the runtime.
 *
 * When this block is present, MDAA creates EventBridge rules matching AgentCore
 * CloudTrail events for this runtime and notifies the `alarms` SNS topic. As with
 * `alarms`, the presence of the block enables it - there is no separate `enabled`
 * flag.
 *
 * **Requires an `alarms` block** that either creates a notification topic
 * (`createNotificationTopic: true`) or references one (`notificationTopicArn`):
 * that topic is the default rule target. Configuring `eventBridgeAlerts` without
 * one fails at synth rather than deploying rules with no target.
 *
 * **Prerequisite:** a CloudTrail trail in the account/region logging the relevant
 * AgentCore events. Management events (the lifecycle APIs such as
 * `UpdateAgentRuntime`) are logged by default on any trail; data events
 * (invocation) are off by default and must be enabled explicitly. Without a trail
 * covering the events a rule matches, that rule never fires.
 *
 * Use cases: real-time security alerting, auth-failure and config-change detection
 *
 * AWS: EventBridge rules on AgentCore CloudTrail events -> SNS (+ optional Lambda)
 *
 * Validation: requires a `rules` map with at least one entry, and an `alarms` topic
 */
export interface EventBridgeConfiguration {
  /**
   * The rules to create, keyed by a short name (e.g. `auth-failure`). The key is
   * part of the rule's resource name, so it should be stable across deployments.
   *
   * Use cases: multiple independent detections on one runtime
   *
   * AWS: EventBridge rules
   *
   * Validation: Required; map of rule name to EventBridgeRuleConfiguration; at least one entry
   **/
  readonly rules: { [name: string]: EventBridgeRuleConfiguration };
}

/**
 * Complete configuration for deploying a custom agent runtime in Bedrock AgentCore.
 * Defines container deployment, VPC networking, lifecycle, auth, and endpoint settings.
 *
 * Use cases: Custom agent runtime deployment, container-based agents, runtime configuration
 *
 * AWS: Amazon Bedrock AgentCore Runtime
 *
 * Validation: agentRuntimeName, agentRuntimeArtifact, and networkConfiguration are required
 */
export interface BedrockAgentcoreRuntimeProps {
  /**
   * Unique name for the agent runtime.
   *
   * Use cases: Runtime identification, agent organization, configuration management
   *
   * AWS: Bedrock AgentCore Runtime name
   *
   * Validation: Required; String
   **/
  readonly agentRuntimeName: string;
  /**
   * Enable X-Ray Transaction Search Config for enhanced trace analysis.
   * This resource is a singleton per AWS account per region.
   * Set to false if this resource already exists in your account/region.
   *
   * Use cases: X-Ray trace search, natural language trace analysis, avoiding resource conflicts
   *
   * AWS: X-Ray Transaction Search Config
   *
   * Validation: Optional; Boolean
   * @default true
   **/
  readonly enableTransactionSearch?: boolean;
  /**
   * Description of the agent runtime.
   *
   * Use cases: Runtime documentation, operational clarity
   *
   * AWS: Bedrock AgentCore Runtime description
   *
   * Validation: Optional; String
   **/
  readonly description?: string;
  /**
   * Container deployment configuration specifying Docker image source.
   *
   * Use cases: Container deployment, Docker image configuration, runtime packaging
   *
   * AWS: Bedrock AgentCore Runtime artifact
   *
   * Validation: Required; AgentRuntimeArtifactProperty
   **/
  readonly agentRuntimeArtifact: AgentRuntimeArtifactProperty;
  /**
   * Key-value environment variables passed to the runtime container.
   *
   * The construct adds `UNIFIED_TRACES_DESTINATION_ENABLED: 'true'` underneath these,
   * routing agent spans to the runtime's own log group, which carries the construct's CMK
   * encryption, retention, and PII masking. A value supplied here takes precedence: `'false'`
   * sends spans to the account-shared `aws/spans` group instead, which has none of those
   * protections.
   *
   * Use cases: Runtime configuration, environment customization, behavior control
   *
   * AWS: Bedrock AgentCore Runtime container environment variables
   *
   * Validation: Optional; Record<string, string>
   **/
  readonly environmentVariables?: { [key: string]: string };
  /**
   * VPC network configuration for secure runtime deployment.
   * MDAA enforces VPC mode for all runtimes.
   *
   * Use cases: VPC deployment, network isolation, private subnet usage, security
   *
   * AWS: Bedrock AgentCore Runtime VPC network configuration
   *
   * Validation: Required; NetworkConfigurationProperty; 1-16 security groups and subnets
   **/
  readonly networkConfiguration: NetworkConfigurationProperty;
  /**
   * Session timeout and maximum lifetime settings.
   *
   * Use cases: Session management, resource control, timeout configuration
   *
   * AWS: Bedrock AgentCore Runtime lifecycle configuration
   *
   * Validation: Optional; LifecycleConfigurationProperty; values 60-28800 seconds
   **/
  readonly lifecycleConfiguration?: LifecycleConfigurationProperty;
  /**
   * Authentication configuration with JWT authorizer support.
   *
   * Use cases: Access control, JWT authentication, OIDC integration
   *
   * AWS: Bedrock AgentCore Runtime authorizer
   *
   * Validation: Optional; AuthorizerConfigurationProperty
   **/
  readonly authorizerConfiguration?: AuthorizerConfigurationProperty;
  /**
   * HTTP headers to forward to agent runtime instances.
   *
   * Use cases: Header forwarding, custom request context, header passthrough
   *
   * AWS: Bedrock AgentCore Runtime request header configuration
   *
   * Validation: Optional; RequestHeaderConfigurationProperty; 1-20 headers
   **/
  readonly requestHeaderConfiguration?: RequestHeaderConfigurationProperty;
  /**
   * Protocol-level configuration for runtime communication.
   * Defines which protocol the agent runtime uses to communicate with clients.
   *
   * Use cases: Protocol configuration, MCP server deployment, A2A communication, HTTP endpoints
   *
   * AWS: Bedrock AgentCore Runtime protocol configuration
   *
   * Validation: Optional; ProtocolConfigurationProperty
   **/
  readonly protocolConfiguration?: string;
  /**
   * IAM resource ARN patterns for Bedrock model invocation permissions.
   * When specified, scopes the bedrock:InvokeModel and bedrock:InvokeModelWithResponseStream
   * permissions to only the listed patterns. Follows IAM Resource element syntax
   * (supports wildcards, e.g. "arn:aws:bedrock:us-east-1::foundation-model/anthropic.*").
   * When omitted, the broad default permissions are preserved (all foundation models).
   *
   * Use cases: Least privilege model access, cost control, compliance, blast radius reduction
   *
   * AWS: IAM Resource element patterns for bedrock:InvokeModel policy statements
   *
   * Validation: Optional; String[]; IAM resource ARN patterns (wildcards allowed)
   *
   * @minItems 1
   **/
  readonly allowedModelArns?: string[];
  /**
   * Existing IAM role ARN for runtime execution.
   * If omitted, a new role is created.
   *
   * Use cases: Role reuse, existing role usage, permission management
   *
   * AWS: IAM role for Bedrock AgentCore Runtime execution
   *
   * Validation: Optional; String; valid IAM role ARN
   **/
  readonly roleArn?: string;
  /**
   * IAM policies to attach to the runtime execution role.
   *
   * Use cases: Custom permissions, service access, policy attachment
   *
   * AWS: IAM policies for runtime execution role
   *
   * Validation: Optional; PolicyProperty[]
   **/
  readonly policies?: PolicyProperty[];
  /**
   * Endpoint configuration for invoking the runtime via Bedrock AgentCore API.
   *
   * Use cases: Runtime invocation, API access, endpoint management
   *
   * AWS: Bedrock AgentCore Runtime endpoint
   *
   * Validation: Optional; RuntimeEndpointProperty
   **/
  readonly runtimeEndpoint?: RuntimeEndpointProperty;
  /**
   * Enforce VPC-only invocation by creating a resource-based policy on the Runtime.
   * When true, MDAA auto-generates a policy restricting invocations to traffic
   * originating from the VPC specified in networkConfiguration.vpcId.
   * Critical for JWT/OAuth callers since SCPs cannot restrict non-IAM principals.
   * The policy's Allow grants only HTTP and WebSocket invocation (InvokeAgentRuntime,
   * InvokeAgentRuntimeWithWebSocketStream). Command, shell and *ForUser calls
   * need the caller's own identity-policy grant.
   *
   * Use cases: VPC-only access for JWT callers, network boundary enforcement
   *
   * AWS: Bedrock AgentCore resource-based policy with aws:SourceVpc condition
   *
   * Validation: Optional; Boolean; requires networkConfiguration.vpcId when true
   **/
  readonly enforceVpcOnly?: boolean;
  /**
   * Resource-based policy settings: the IAM principals allowed to invoke this runtime over SigV4.
   * When set, MDAA renders the runtime's resource policy (with or without `enforceVpcOnly`) naming
   * the listed principals and denying every other one, and adds a resource policy to each runtime
   * endpoint granting the listed principals invocation through it. This restricts callers wherever
   * the bedrock-agentcore VPC endpoint comes from, including one MDAA did not create.
   *
   * Use cases: One orchestrator role invokes the runtime; principal control behind an LZA- or
   * centrally-owned VPC endpoint
   *
   * AWS: Bedrock AgentCore resource-based policies on the runtime and its endpoints
   *
   * Validation: Optional; RuntimeResourcePolicyProperty; not allowed with authorizerConfiguration
   **/
  readonly resourcePolicy?: RuntimeResourcePolicyProperty;
  /**
   * CloudWatch Logs retention period for the runtime log group, in days. Accepts any CloudWatch Logs
   * `RetentionDays` value; `9999` (`RetentionDays.INFINITE`) means never-expire and can be set
   * explicitly to lock indefinite retention into config. Omitting the field is equivalent to `9999`
   * - the log-protection Custom Resource applies no retention policy, leaving the service-created log
   * groups at CloudWatch's never-expire default (logs are kept, and billed, forever) unless a finite
   * value is set.
   *
   * Use cases: Log retention policy, cost management, compliance retention requirements
   *
   * AWS: CloudWatch Logs log group retention
   *
   * Validation: Optional; Number; must be a valid RetentionDays value (9999 for never-expire) - validated at synth
   * @default 9999
   **/
  readonly logRetentionDays?: number;
  /**
   * CloudWatch Data Protection configuration for the runtime log groups.
   *
   * PII masking and customer-managed KMS encryption are always-on, built-in behavior
   * and cannot be disabled. This optional configuration only allows tightening the
   * posture (adding identifiers) and can never reduce the built-in compliance baseline.
   *
   * Use cases: extending PII masking with additional identifiers
   *
   * AWS: CloudWatch Logs Data Protection Policy
   *
   * Validation: Optional; DataProtectionProperty; additive only
   **/
  readonly dataProtection?: DataProtectionProperty;
  /**
   * Optional CloudWatch Alarms configuration. When present, MDAA creates alarms
   * on AgentCore service metrics (error rate, throttle count) and notifies an
   * SNS topic. Omit to deploy no alarms (opt-in, zero baseline impact).
   *
   * Use cases: production incident detection, error-rate and throttle alerting
   *
   * AWS: CloudWatch Alarms + SNS notification
   *
   * Validation: Optional; AlarmsConfiguration
   **/
  readonly alarms?: AlarmsConfiguration;
  /**
   * Optional EventBridge alerting configuration. When present, MDAA creates
   * EventBridge rules on this runtime's AgentCore CloudTrail events, notifying the
   * `alarms` SNS topic (and optionally a customer-supplied remediation Lambda).
   * Omit to create no rules (opt-in, zero baseline impact).
   *
   * Requires an `alarms` block supplying a notification topic, and a CloudTrail
   * trail logging the matched AgentCore events.
   *
   * Use cases: real-time auth-failure and configuration-change alerting
   *
   * AWS: EventBridge rules on AgentCore CloudTrail events -> SNS
   *
   * Validation: Optional; EventBridgeConfiguration; requires an alarms topic
   **/
  readonly eventBridgeAlerts?: EventBridgeConfiguration;
  /**
   * Containment runbooks for the execution role, created by default. `contain` attaches a deny-all
   * policy to the role so a compromised agent's AWS calls fail, including from sessions already running
   * and from credentials copied out of them; `release` detaches it once the release gate has passed.
   * Nothing changes for the agent until `contain` is run.
   *
   * Use cases: incident response on a compromised agent, automated containment from detection findings
   *
   * AWS: IAM managed policies + role, Systems Manager Automation documents
   *
   * Validation: Optional; ContainmentProperty
   **/
  readonly containment?: ContainmentProperty;
  /**
   * Bedrock Guardrail the agent's model calls go through. Passes the guardrail to the container,
   * grants the execution role what a model call through it needs, and unless `enforce` is false,
   * denies the role's `InvokeModel` and `InvokeModelWithResponseStream` calls that do not name it.
   *
   * Use cases: Mandatory content filtering for an agent's model calls; Denying model calls that drop the guardrail
   *
   * AWS: Bedrock Guardrails; IAM `bedrock:GuardrailIdentifier` condition key
   *
   * Validation: Optional; RuntimeGuardrailProperty
   **/
  readonly guardrail?: RuntimeGuardrailProperty;
}

/** L3 construct props combining runtime config with MDAA infrastructure properties. */
export interface BedrockAgentcoreRuntimeL3ConstructProps extends MdaaL3ConstructProps, BedrockAgentcoreRuntimeProps {}

export class BedrockAgentcoreRuntimeL3Construct extends MdaaL3Construct {
  public readonly runtime: bedrockagentcore.CfnRuntime;
  public readonly runtimeEndpoint?: bedrockagentcore.CfnRuntimeEndpoint;
  public readonly runtimeRole?: MdaaRole;
  /** MDAA-created Cognito IdP; undefined unless the `cognito` authorizer path is configured. */
  public readonly cognitoAuth?: AgentcoreCognitoAuth;
  /** Containment runbooks and policies; undefined when `containment.enabled` is `false`. */
  public readonly containment?: RuntimeContainment;
  /** The auto-contain rule and its roles; undefined unless `containment.autoContain` is set. */
  public readonly autoContainment?: RuntimeAutoContainment;
  private readonly repositoryArn?: string;
  protected readonly props: BedrockAgentcoreRuntimeL3ConstructProps;
  /** KMS key created for log-group encryption; reused for the alarm SNS topic when one is created. */
  private logGroupKmsKey?: MdaaKmsKey;
  /** Memoized backing field for {@link sanitizedRuntimeName}. */
  private _sanitizedRuntimeName?: string;
  /**
   * Sanitized endpoint name, which is the qualifier in the `Name` metric dimension.
   * Undefined when no runtimeEndpoint is configured, in which case the service
   * records metrics under the DEFAULT qualifier.
   */
  private sanitizedEndpointName?: string;

  /**
   * Sanitized runtime name: the value given to the CfnRuntime, the prefix of the `Name`
   * metric dimension the AgentCore service publishes (`<name>::<qualifier>`), and the
   * log-group prefix the execution role's `logs:PutResourcePolicy` grant is scoped to.
   *
   * Computed on first access rather than in the constructor so the several call sites
   * that need it cannot be broken by reordering. It is a pure function of the naming
   * module and `agentRuntimeName` - it creates no constructs - so the first caller wins
   * and every later caller gets the identical string.
   */
  private get sanitizedRuntimeName(): string {
    // The cap is passed to sanitizeBedrockAgentcoreName as well as resourceName so it is enforced
    // AFTER any `r_` prefix is prepended (a naming prefix beginning with a non-letter would otherwise
    // push the name past the 48-char AgentRuntimeName limit). The AgentCore Harness construct's
    // harnessResourceName applies the same guard.
    this._sanitizedRuntimeName ??= sanitizeBedrockAgentcoreName(
      this.props.naming
        .withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_RUNTIME)
        .resourceName(this.props.agentRuntimeName, MAX_RUNTIME_NAME_LENGTH),
      'r_',
      MAX_RUNTIME_NAME_LENGTH,
    );
    return this._sanitizedRuntimeName;
  }

  /**
   * ARN of the runtime's DEFAULT endpoint, which AgentCore creates with the runtime. A session started without a
   * qualifier runs under it, so containment and the endpoint resource policies both name it.
   */
  private get defaultEndpointArn(): string {
    return `${this.runtime.attrAgentRuntimeArn}/runtime-endpoint/DEFAULT`;
  }

  constructor(scope: Construct, id: string, props: BedrockAgentcoreRuntimeL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    this.validateGuardrail(props);

    // Build artifact property and get repository ARN if building from source or using containerUri
    const { artifactProperty, repositoryArn } = this.buildArtifactProperty(props.agentRuntimeArtifact);
    this.repositoryArn = repositoryArn;

    // Create or reference IAM role for the runtime
    const { role: runtimeRole, grantedActions } = this.createOrReferenceRuntimeRole(props);
    this.runtimeRole = runtimeRole instanceof MdaaRole ? runtimeRole : undefined;

    // Get role ARN
    const roleArn = this.getRoleArn(runtimeRole);

    // Validate VPC configuration is provided (MDAA security requirement)
    if (!props.networkConfiguration) {
      throw new Error(
        'networkConfiguration is required. MDAA enforces VPC deployment for Bedrock AgentCore Runtime to maintain the highest security standards.',
      );
    }

    // Reject a principal list on a JWT runtime, or entries that can never match a caller, before any resource is built.
    validateRuntimeResourcePolicy(props.resourcePolicy, props.authorizerConfiguration !== undefined);

    // Fail fast at synth on an invalid log-retention value. `9999` (RetentionDays.INFINITE) is
    // accepted as an explicit never-expire choice; the log-protection Custom Resource applies no
    // retention policy for it (never sending the sentinel to its raw PutRetentionPolicy call, which
    // rejects 9999), yielding the same never-expire result as omitting the field.
    validateLogRetentionDays(props.logRetentionDays, 'logRetentionDays');

    // Create the MDAA-managed Cognito IdP when opted in. Created before the runtime so the
    // authorizer can consume the pool's CDK token directly: the pool feeds the runtime and
    // never the reverse, so there is no circular dependency.
    this.cognitoAuth = this.createCognitoAuth(props.authorizerConfiguration);

    // Build typed runtime properties for CloudFormation
    warnOnSpanDestinationOptOut(
      this,
      '@aws-mdaa/bedrock-agentcore-runtime:spanDestinationOptOut',
      props.environmentVariables,
    );
    const runtimeProps: bedrockagentcore.CfnRuntimeProps = {
      agentRuntimeName: this.sanitizedRuntimeName,
      agentRuntimeArtifact: artifactProperty,
      roleArn: roleArn,
      networkConfiguration: buildNetworkConfiguration(props.networkConfiguration),
      // Optional properties - left undefined when not configured so the synthesized
      // template omits them entirely (matching the prior passthrough behavior).
      description: props.description,
      environmentVariables: this.buildEnvironmentVariables(props.environmentVariables),
      protocolConfiguration: props.protocolConfiguration,
      lifecycleConfiguration: props.lifecycleConfiguration
        ? buildLifecycleConfiguration(props.lifecycleConfiguration)
        : undefined,
      authorizerConfiguration: props.authorizerConfiguration
        ? buildAuthorizerConfiguration(props.authorizerConfiguration, this.cognitoAuth)
        : undefined,
      requestHeaderConfiguration: props.requestHeaderConfiguration
        ? buildRequestHeaderConfiguration(props.requestHeaderConfiguration)
        : undefined,
    };

    // Create the runtime using the typed CfnRuntime construct
    this.runtime = new bedrockagentcore.CfnRuntime(this, 'Runtime', runtimeProps);

    // Create CloudWatch Logs ResourcePolicy to allow X-Ray to write logs
    // This is required for TransactionSearchConfig to function properly
    const xrayResourcePolicy = new ResourcePolicy(this, 'XRayResourcePolicy', {
      policyStatements: [
        new PolicyStatement({
          sid: 'TransactionSearchXRayAccess',
          effect: Effect.ALLOW,
          principals: [new ServicePrincipal('xray.amazonaws.com')],
          actions: ['logs:PutLogEvents'],
          resources: [
            `arn:${Stack.of(this).partition}:logs:${Stack.of(this).region}:${Stack.of(this).account}:log-group:aws/spans:*`,
            `arn:${Stack.of(this).partition}:logs:${Stack.of(this).region}:${Stack.of(this).account}:log-group:/aws/application-signals/data:*`,
          ],
          conditions: {
            ArnLike: {
              'aws:SourceArn': `arn:${Stack.of(this).partition}:xray:${Stack.of(this).region}:${Stack.of(this).account}:*`,
            },
            StringEquals: {
              'aws:SourceAccount': Stack.of(this).account,
            },
          },
        }),
      ],
    });

    // Create X-Ray Transaction Search Config for enhanced trace analysis if enabled
    // This enables natural language search and analysis of X-Ray traces for the agent runtime
    // Note: This resource is a singleton per AWS account per region
    // Set enableTransactionSearch to false if this resource already exists in your account/region
    if (props.enableTransactionSearch !== false) {
      const transactionSearchConfig = new xray.CfnTransactionSearchConfig(this, 'TransactionSearchConfig', {
        indexingPercentage: 1,
      });

      // Ensure the resource policy is created before the transaction search config
      transactionSearchConfig.node.addDependency(xrayResourcePolicy);
    }

    // Create runtime endpoint if specified.
    // Created before log protection so the log protection Custom Resource can depend
    // on the endpoint resource (the service creates a per-endpoint log group).
    if (props.runtimeEndpoint) {
      this.runtimeEndpoint = this.createRuntimeEndpoint(props.runtimeEndpoint, props.agentRuntimeName);
    }

    // Apply CMK encryption, retention, and data protection to service-created log groups.
    // This is always-on, built-in compliance behavior - it cannot be disabled by config.
    this.createLogProtection(props);

    // Create the resource-based policies restricting invocations to VPC-only traffic and/or listed principals
    this.createResourcePolicies(props);

    // Create the AgentCore interface VPC endpoint if requested
    this.createVpcEndpoint(props);

    // Warn when nothing MDAA creates restricts which IAM principals may invoke a SigV4 runtime
    this.warnIfInvokersUnrestricted(props);

    // Create optional CloudWatch alarms on the runtime's service metrics. The topic they notify, created
    // here or referenced by ARN, is resolved once and handed to the EventBridge rules below as their target,
    // rather than stashed on the instance - the value is only needed between these calls.
    const createdTopic = props.alarms ? this.createAlarms(props.alarms, props.agentRuntimeName) : undefined;
    const notificationTopic = createdTopic ?? this.importNotificationTopic(props.alarms);

    // Create optional EventBridge rules alerting on this runtime's CloudTrail events
    if (props.eventBridgeAlerts) {
      this.createEventBridgeAlerts(props.eventBridgeAlerts, props.alarms, props.agentRuntimeName, notificationTopic);
    }

    this.containment = this.createContainment(props, runtimeRole);
    if (this.containment && props.containment?.autoContain) {
      this.autoContainment = this.createAutoContainment(props, {
        autoContain: props.containment.autoContain,
        containment: this.containment,
        executionRoleArn: this.getRoleArn(runtimeRole),
        executionRoleId: runtimeRole instanceof MdaaRole ? runtimeRole.roleId : undefined,
        executionRoleGrantedActions: grantedActions,
        notificationTopic,
      });
    }

    // Store runtime information in SSM Parameter Store
    this.storeSSMParameters(props.agentRuntimeName);

    // Publish the MDAA-created pool's identifiers for callers that must authenticate against it
    if (this.cognitoAuth) {
      this.storeCognitoParameters(this.cognitoAuth, props.agentRuntimeName);
    }
  }

  /**
   * Rejects a guardrail configuration that would fail every model call or quietly not enforce, and
   * warns when MDAA cannot attach the guardrail grants to a referenced role, or when the Deny would
   * also deny an endpoint pinned to an earlier runtime version.
   */
  private validateGuardrail(props: BedrockAgentcoreRuntimeProps): void {
    if (!props.guardrail) {
      return;
    }
    validateRuntimeGuardrail({
      guardrail: props.guardrail,
      environmentVariables: props.environmentVariables,
      roleArn: props.roleArn,
    });
    // validateRuntimeGuardrail rejects enforce with roleArn, so a referenced role here has enforce: false.
    if (props.roleArn) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:guardrailReferencedRole',
        `guardrail grants are not attached to the referenced execution role ${props.roleArn}. Grant it ` +
          'bedrock:ApplyGuardrail on the guardrail (and on its guardrail profile, for a Standard-tier guardrail) ' +
          'and kms:Decrypt on its key, or model calls through the guardrail fail.',
      );
    }
    const pinnedVersion = props.runtimeEndpoint?.agentRuntimeVersion;
    if (props.guardrail.enforce !== false && pinnedVersion !== undefined) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:guardrailPinnedEndpoint',
        `runtimeEndpoint pins runtime version ${pinnedVersion}, but the guardrail ` +
          'Deny applies to every runtime version: a pinned version created without these guardrail variables is ' +
          'denied every model call. Move the endpoint to a version created with them.',
      );
    }
  }

  /**
   * Creates the MDAA-managed Cognito user pool and app client when the `cognito` authorizer
   * path is configured, via either `customJwtAuthorizer` or the deprecated `jwtAuthorizer`
   * alias. Returns undefined for every other configuration, including AWS IAM (no authorizer)
   * and a user-supplied `discoveryUrl` — neither creates Cognito resources.
   *
   * The `cognito`/`discoveryUrl` XOR is validated here rather than only in
   * {@link buildAuthorizerConfiguration}, so a config naming both fails before any pool is
   * created instead of after.
   */
  private createCognitoAuth(
    authorizerConfiguration?: AuthorizerConfigurationProperty,
  ): AgentcoreCognitoAuth | undefined {
    if (!authorizerConfiguration) {
      return undefined;
    }
    const jwtConfig = resolveJwtAuthorizerConfig(authorizerConfiguration);
    if (!jwtConfig) {
      return undefined;
    }
    validateJwtAuthorizerIdpSource(jwtConfig);
    if (!jwtConfig.cognito) {
      return undefined;
    }
    return createAgentcoreCognitoAuth(this, 'CognitoAuth', {
      cognitoConfig: jwtConfig.cognito,
      naming: this.props.naming,
    });
  }

  /**
   * Publishes the MDAA-created pool's identifiers so callers can authenticate against it
   * without reading the CloudFormation stack. The discovery URL is published for the
   * caller's own token validation — the runtime itself consumes the CDK token directly,
   * because an SSM dynamic reference would not satisfy its synth-time URL pattern check.
   */
  private storeCognitoParameters(cognitoAuth: AgentcoreCognitoAuth, runtimeName: string): void {
    const params: { name: string; value: string }[] = [
      { name: 'user-pool-id', value: cognitoAuth.userPool.userPoolId },
      { name: 'client-id', value: cognitoAuth.userPoolClient.userPoolClientId },
      { name: 'discovery-url', value: cognitoAuth.discoveryUrl },
    ];
    if (cognitoAuth.userPoolDomain) {
      params.push({ name: 'domain', value: cognitoAuth.userPoolDomain.domainName });
    }
    params.forEach(({ name, value }) => {
      new MdaaParamAndOutput(this, {
        resourceType: 'cognito',
        resourceId: runtimeName,
        name: name,
        value: value,
        ...this.props,
      });
    });
  }

  /**
   * Applies the span-destination default beneath the configured variables (see
   * {@link buildAgentCoreEnvironmentVariables}), then the guardrail variables. The guardrail
   * variables cannot collide with configured ones, which {@link validateRuntimeGuardrail} rejects.
   */
  private buildEnvironmentVariables(configured?: { [key: string]: string }): { [key: string]: string } {
    return {
      ...buildAgentCoreEnvironmentVariables(configured),
      ...(this.props.guardrail ? buildGuardrailEnvironmentVariables(this.props.guardrail) : {}),
    };
  }

  /**
   * Creates CloudWatch alarms on the runtime's AgentCore service metrics
   * (error rate, throttle count) and wires them to an SNS topic. Delegates to
   * the shared {@link createAgentCoreAlarms} helper. When a topic is created,
   * the module's log-group KMS key is reused for encryption; the topic and
   * alarms publish their own SSM parameters via MdaaSnsTopic/MdaaAlarm.
   *
   * The caller must invoke this after {@link createLogProtection}, which assigns
   * the log-group KMS key. Asserted below rather than left to call ordering: a
   * reordering would otherwise pass `masterKey: undefined` and could produce an
   * unencrypted notification topic.
   *
   * @returns the module-created SNS topic, when one was created. Returned rather
   * than discarded so the EventBridge rules can target the same topic.
   */
  private createAlarms(alarms: AlarmsConfiguration, runtimeName: string): ITopic | undefined {
    if (alarms.createNotificationTopic && !this.logGroupKmsKey) {
      throw new Error(
        'Internal error: the log-group KMS key must be created before the alarm notification topic ' +
          'so the topic can be CMK-encrypted. createAlarms must run after createLogProtection.',
      );
    }

    // A created topic with no subscribers accepts every alarm and EventBridge
    // notification and discards it - the alerting deploys cleanly and is inert. Warn
    // rather than fail: subscriptions can legitimately be managed out-of-band (e.g. a
    // chatbot or an existing distribution list attached outside MDAA).
    if (alarms.createNotificationTopic && !alarms.notificationEmails?.length) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:alarmTopicWithoutSubscribers',
        `alarms.createNotificationTopic is true but alarms.notificationEmails is not set, so the created SNS ` +
          `topic has no subscribers. CloudWatch alarms${this.props.eventBridgeAlerts ? ' and eventBridgeAlerts rules' : ''} ` +
          `will publish to it and the notifications will be discarded. Set alarms.notificationEmails, or subscribe ` +
          `to the topic ARN exported to SSM out-of-band.`,
      );
    }

    // An existing topic is outside MDAA's control: its encryption, its resource
    // policy, and its subscriptions are all invisible at synth. Mirrors the
    // equivalent advisory on the EventBridge imported-topic path in
    // createEventBridgeAlerts, so both paths tell the operator the same thing.
    if (alarms.notificationTopicArn) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:alarmsImportedTopicEncryption',
        `alarms.notificationTopicArn references the existing SNS topic ${alarms.notificationTopicArn}, whose ` +
          `configuration MDAA cannot verify or modify at synth. Ensure that topic is encrypted with a customer-managed ` +
          `KMS key (so alarm notifications are protected at rest), allows the cloudwatch.amazonaws.com service ` +
          `principal to sns:Publish and to use that key, and has at least one subscriber.`,
      );
    }

    const result = createAgentCoreAlarms(this, 'Alarms', {
      resourceName: runtimeName,
      // Scopes the alarms to this runtime. The service publishes the full triple
      // {Resource, Operation, Name}, and CloudWatch matches dimensions exactly, so
      // all three must be supplied or the alarms receive no datapoints.
      resourceArn: this.runtime.attrAgentRuntimeArn,
      // `Name` is `<runtimeName>::<qualifier>`. The qualifier is the endpoint the
      // caller invokes; when no endpoint is configured the service records metrics
      // under DEFAULT. Note metrics are per-qualifier, so this alarm observes only
      // this endpoint - see AGENTCORE_METRIC_NAME_DIMENSION_NAME.
      metricNameDimensionValue: `${this.sanitizedRuntimeName}::${this.sanitizedEndpointName ?? 'DEFAULT'}`,
      naming: this.props.naming,
      // Runtime publishes TotalErrors; other AgentCore services differ.
      errorMetricNames: AGENTCORE_RUNTIME_ERROR_METRICS,
      errorRateThreshold: alarms.errorRateThreshold,
      throttleCountThreshold: alarms.throttleCountThreshold,
      notificationTopicArn: alarms.notificationTopicArn,
      createNotificationTopic: alarms.createNotificationTopic,
      notificationEmails: alarms.notificationEmails,
      masterKey: alarms.createNotificationTopic ? this.logGroupKmsKey : undefined,
      metricNamespace: alarms.metricNamespace,
      dimensions: alarms.dimensions,
      periodSeconds: alarms.periodSeconds,
      evaluationPeriods: alarms.evaluationPeriods,
      datapointsToAlarm: alarms.datapointsToAlarm,
    });

    return result.topic;
  }

  /**
   * Creates EventBridge rules alerting on this runtime's AgentCore CloudTrail
   * events, targeting the alarms SNS topic. Delegates to the shared
   * {@link createAgentCoreEventBridgeRules} helper.
   *
   * The rules are scoped to this runtime by both its ID and its ARN, because the
   * CloudTrail `requestParameters` field carrying the runtime's identity differs
   * per API (the lifecycle APIs take `agentRuntimeId`; invocation takes the ARN).
   *
   * @param notificationTopic the alarms topic, created by {@link createAlarms} or imported by
   * {@link importNotificationTopic}. Passed in rather than read from instance state so the dependency on
   * createAlarms having already run is explicit in the signature.
   */
  private createEventBridgeAlerts(
    eventBridgeAlerts: EventBridgeConfiguration,
    alarms: AlarmsConfiguration | undefined,
    runtimeName: string,
    notificationTopic?: ITopic,
  ): void {
    // The rules' default target is the alarms topic. Without a topic the rules would
    // deploy with no target and silently notify nothing, so fail at synth instead.
    if (!alarms) {
      throw new Error(
        'eventBridgeAlerts requires an alarms block to supply the notification topic that the rules target. ' +
          'Add an alarms block setting either createNotificationTopic: true (module-created CMK-encrypted topic) ' +
          'or notificationTopicArn (existing topic).',
      );
    }

    if (!notificationTopic) {
      throw new Error(
        'eventBridgeAlerts requires the alarms block to supply a notification topic, but it sets neither ' +
          'createNotificationTopic nor notificationTopicArn.',
      );
    }
    if (!alarms.createNotificationTopic && alarms.notificationTopicArn) {
      // Each rule publishes through its own delivery role, whose identity policy grants sns:Publish on the
      // topic, so the topic policy needs no grant. A CMK-encrypted topic's key policy is the one thing MDAA
      // cannot grant for a topic it did not create, and cannot see at synth time, so warn rather than fail.
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:eventBridgeAlertsImportedTopicGrant',
        `eventBridgeAlerts notifies the existing SNS topic ${alarms.notificationTopicArn} through a delivery ` +
          `role per rule, which needs no grant in the topic policy. If that topic is CMK-encrypted, its key policy ` +
          `must let those roles use the key, which MDAA cannot grant for a topic it did not create, or the ` +
          `notifications are dropped.`,
      );
    }

    createAgentCoreEventBridgeRules(this, 'EventBridgeAlerts', {
      resourceName: runtimeName,
      naming: this.props.naming,
      rules: eventBridgeAlerts.rules,
      notificationTopic,
      // Control-plane APIs that name the runtime in the request body.
      resourceRequestParameters: {
        [AGENTCORE_RUNTIME_ID_REQUEST_PARAMETER]: this.runtime.attrAgentRuntimeId,
        [AGENTCORE_RUNTIME_ARN_REQUEST_PARAMETER]: this.runtime.attrAgentRuntimeArn,
      },
      // Required for invocation events, whose requestParameters is null - the runtime
      // is identified only in detail.resources[].ARN. The endpoint ARN is included
      // because CloudTrail records it alongside the runtime on invoke.
      resourceArns: [
        this.runtime.attrAgentRuntimeArn,
        ...(this.runtimeEndpoint ? [this.runtimeEndpoint.attrAgentRuntimeEndpointArn] : []),
      ],
    });
  }

  private resolveContainerConfiguration(containerConfig: ContainerConfigurationProperty): {
    containerUri: string;
    repositoryArn?: string;
  } {
    // If ContainerUri is provided, use it directly and parse repository ARN
    if (containerConfig.containerUri) {
      return {
        containerUri: containerConfig.containerUri,
        repositoryArn: parseEcrRepositoryArn(containerConfig.containerUri, Stack.of(this).partition),
      };
    }
    // If CodePath is provided, build Docker image and push to ECR
    if (containerConfig.codePath) {
      return this.buildAndPushDockerImage(containerConfig);
    }

    throw new Error('ContainerConfiguration must have either containerUri or codePath specified.');
  }

  private buildArtifactProperty(artifactConfig: AgentRuntimeArtifactProperty): {
    artifactProperty: bedrockagentcore.CfnRuntime.AgentRuntimeArtifactProperty;
    repositoryArn?: string;
  } {
    const { containerUri, repositoryArn } = this.resolveContainerConfiguration(artifactConfig.containerConfiguration);

    return {
      artifactProperty: {
        containerConfiguration: {
          containerUri: containerUri,
        },
      },
      repositoryArn,
    };
  }

  private buildAndPushDockerImage(containerConfig: ContainerConfigurationProperty): {
    containerUri: string;
    repositoryArn: string;
  } {
    const codePath = containerConfig.codePath!;

    // Determine platform
    const platformStr = containerConfig.platform || 'linux/arm64';
    const platformEnum = platformStr === 'linux/amd64' ? Platform.LINUX_AMD64 : Platform.LINUX_ARM64; // Default to ARM64 for AgentCore

    // Build and push Docker image using CDK's DockerImageAsset
    const dockerImage = new DockerImageAsset(this, 'DockerImage', {
      directory: codePath,
      platform: platformEnum,
    });

    return {
      containerUri: dockerImage.imageUri,
      repositoryArn: dockerImage.repository.repositoryArn,
    };
  }

  /**
   * Creates the execution role, or references the one `roleArn` names.
   *
   * @returns the role, and for a created role the actions its `Allow` statements grant, module and `policies`
   * alike, for the auto-contain overlap check; a referenced role's grants are not known
   */
  private createOrReferenceRuntimeRole(props: BedrockAgentcoreRuntimeProps): {
    role: MdaaRole | MdaaRoleRef;
    grantedActions?: string[];
  } {
    // If RoleArn is provided, return a reference
    if (props.roleArn) {
      return {
        role: {
          arn: props.roleArn,
          name: props.roleArn.split('/').pop()!,
        },
      };
    }

    const stack = Stack.of(this);
    const accountId = stack.account;
    const region = stack.region;

    // Create trust policy with conditions
    const trustPolicy = new ServicePrincipal('bedrock-agentcore.amazonaws.com', {
      conditions: {
        StringEquals: {
          'aws:SourceAccount': accountId,
        },
        ArnLike: {
          'aws:SourceArn': `arn:${stack.partition}:bedrock-agentcore:${region}:${accountId}:*`,
        },
      },
    });

    // Build inline policy statements
    const policyStatements: PolicyStatement[] = [
      // ECR Token Access
      // Note: ecr:GetAuthorizationToken does not support resource-level permissions per AWS service design.
      // This is a global operation that retrieves authentication tokens for ECR registries.
      // Reference: https://docs.aws.amazon.com/AmazonECR/latest/userguide/security_iam_id-based-policy-examples.html
      new PolicyStatement({
        sid: 'ECRTokenAccess',
        effect: Effect.ALLOW,
        actions: ['ecr:GetAuthorizationToken'],
        resources: ['*'],
      }),
      // CloudWatch Logs permissions
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['logs:DescribeLogStreams', 'logs:CreateLogGroup'],
        resources: [`arn:${stack.partition}:logs:${region}:${accountId}:log-group:/aws/bedrock-agentcore/runtimes/*`],
      }),
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['logs:DescribeLogGroups'],
        resources: [`arn:${stack.partition}:logs:${region}:${accountId}:log-group:*`],
      }),
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [
          `arn:${stack.partition}:logs:${region}:${accountId}:log-group:/aws/bedrock-agentcore/runtimes/*:log-stream:*`,
        ],
      }),
      // X-Ray tracing permissions
      // Note: X-Ray tracing actions do not support resource-level permissions per AWS service design.
      // These are service-level operations for distributed tracing.
      // Reference: https://docs.aws.amazon.com/xray/latest/devguide/security_iam_id-based-policy-examples.html
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          'xray:PutTraceSegments',
          'xray:PutTelemetryRecords',
          'xray:GetSamplingRules',
          'xray:GetSamplingTargets',
        ],
        resources: ['*'],
      }),
      // CloudWatch Metrics (Bedrock AgentCore namespace only)
      // Note: cloudwatch:PutMetricData does not support resource-level permissions per AWS service design.
      // However, we restrict access using a condition key to limit metrics to 'bedrock-agentcore' namespace only.
      // This is the most restrictive configuration possible for this action.
      // Reference: https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/iam-identity-based-access-control-cw.html
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: {
          StringEquals: {
            'cloudwatch:namespace': 'bedrock-agentcore',
          },
        },
      }),
      // AgentCore names this runtime's identity <AgentRuntimeName>-<suffix>, generating the suffix at create time, so '-*' is the narrowest match.
      // AgentCore fetches the runtime's tokens with its service-linked role, so this grant only governs agent code.
      new PolicyStatement({
        sid: 'GetAgentAccessToken',
        effect: Effect.ALLOW,
        actions: [
          'bedrock-agentcore:GetWorkloadAccessToken',
          'bedrock-agentcore:GetWorkloadAccessTokenForJWT',
          'bedrock-agentcore:GetWorkloadAccessTokenForUserId',
        ],
        resources: [
          `arn:${stack.partition}:bedrock-agentcore:${region}:${accountId}:workload-identity-directory/default`,
          `arn:${stack.partition}:bedrock-agentcore:${region}:${accountId}:workload-identity-directory/default/workload-identity/${this.sanitizedRuntimeName}-*`,
        ],
      }),
      // Bedrock Model Invocation
      new PolicyStatement({
        sid: 'BedrockModelInvocation',
        effect: Effect.ALLOW,
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: props.allowedModelArns ?? [
          `arn:${stack.partition}:bedrock:*::foundation-model/*`,
          `arn:${stack.partition}:bedrock:${region}:${accountId}:*`,
        ],
      }),
    ];

    // Span destination: AgentCore calls PutResourcePolicy on the agent's log group to
    // authorize X-Ray to deliver spans there. Granted only when the destination is in use -
    // an opt-out deployment sends spans to the shared aws/spans group, which the separate
    // XRayResourcePolicy already authorizes, so this permission would go unused.
    //
    // Scoped to this runtime's own log groups rather than the /runtimes/* wildcard the
    // statements above use: PutResourcePolicy rewrites a log group's resource policy, so a
    // wildcard would let one agent's execution role alter every other agent's.
    if (spanDestinationEnabled(props.environmentVariables)) {
      policyStatements.push(
        new PolicyStatement({
          sid: 'SpanDestinationResourcePolicy',
          effect: Effect.ALLOW,
          actions: ['logs:PutResourcePolicy'],
          resources: [
            `arn:${stack.partition}:logs:${region}:${accountId}:log-group:/aws/bedrock-agentcore/runtimes/${this.sanitizedRuntimeName}-*`,
          ],
        }),
      );
    }

    // ECR Image Access - specific repository if Docker image was built or containerUri provided
    if (this.repositoryArn) {
      policyStatements.push(
        new PolicyStatement({
          sid: 'ECRRepositoryAccess',
          effect: Effect.ALLOW,
          actions: ['ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage'],
          resources: [this.repositoryArn],
        }),
      );
    }

    if (props.guardrail) {
      policyStatements.push(...buildRuntimeGuardrailStatements(this, props.guardrail));
    }

    // Add custom policy statements from config
    policyStatements.push(...extractCustomPolicyStatements(props.policies));
    const grantedActions = policyStatements
      .filter(statement => statement.effect === Effect.ALLOW)
      .flatMap(statement => statement.actions);

    // Build managed policies list
    const managedPolicies =
      props.policies
        ?.filter(p => p.policyArn)
        .map(p =>
          ManagedPolicy.fromManagedPolicyArn(this, `ManagedPolicy-${p.policyArn!.split('/').pop()}`, p.policyArn!),
        ) ?? [];

    // Create managed policy document instead of inline policy for compliance
    const runtimeManagedPolicy = new ManagedPolicy(this, 'RuntimeManagedPolicy', {
      managedPolicyName: this.props.naming
        .withResourceType(MdaaResourceType.IAM_POLICY)
        .resourceName(`bedrock-agentcore-runtime-${props.agentRuntimeName}`, 128),
      description: `Managed policy for Bedrock AgentCore Runtime: ${props.agentRuntimeName}`,
      document: new PolicyDocument({
        statements: policyStatements,
      }),
    });

    // Add the runtime managed policy to the list
    managedPolicies.push(runtimeManagedPolicy);
    this.validateContainmentHeadroom(props, managedPolicies.length);

    // Create the role with MdaaRole using only managed policies
    const mdaaRole = new MdaaRole(this, 'RuntimeRole', {
      naming: this.props.naming,
      roleName: `bedrock-agentcore-runtime-${props.agentRuntimeName}`,
      assumedBy: trustPolicy,
      description: `IAM role for Bedrock AgentCore Runtime: ${props.agentRuntimeName}`,
      managedPolicies: managedPolicies,
    });

    const wildcardReason =
      'Wildcard resources required for ECR GetAuthorizationToken (global service), X-Ray, CloudWatch Metrics (scoped by namespace condition), and Bedrock foundation models. ' +
      "logs:PutResourcePolicy uses a wildcard suffix because AgentCore appends the endpoint qualifier to the log group name at runtime; it is scoped to this runtime's own log-group prefix (/aws/bedrock-agentcore/runtimes/<runtimeName>-*), not to all runtimes. " +
      'See https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatchlogs.html' +
      (props.guardrail?.crossRegionProfileId ? `. ${GUARDRAIL_PROFILE_WILDCARD_REASON}` : '');

    // Add cdk-nag suppressions for the managed policy
    MdaaNagSuppressions.addCodeResourceSuppressions(
      runtimeManagedPolicy,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason: wildcardReason,
        },
      ],
      true,
    );

    // Add cdk-nag suppressions for the role
    MdaaNagSuppressions.addCodeResourceSuppressions(
      mdaaRole,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason: wildcardReason,
        },
      ],
      true,
    );

    if (managedPolicies.length > 0) {
      MdaaNagSuppressions.addCodeResourceSuppressions(
        mdaaRole,
        [
          {
            id: 'AwsSolutions-IAM4',
            reason: 'Using customer managed policies for Bedrock AgentCore Runtime as required for compliance',
          },
        ],
        true,
      );
    }

    return { role: mdaaRole, grantedActions };
  }

  /**
   * Fails synth when the created execution role has no managed-policy slot left for the containment
   * policy, so a role that could not take it fails here instead of failing `contain` mid-incident.
   */
  private validateContainmentHeadroom(props: BedrockAgentcoreRuntimeProps, attachedCount: number): void {
    if (props.containment?.enabled === false) {
      return;
    }
    validateManagedPolicyHeadroom({
      runtimeName: props.agentRuntimeName,
      attachedCount,
      quota: resolveManagedPoliciesPerRoleQuota(this.node.tryGetContext(MANAGED_POLICIES_PER_ROLE_QUOTA_CONTEXT_KEY)),
    });
  }

  /**
   * Creates the containment runbooks unless `containment.enabled` is `false`, which `containment.autoContain`
   * cannot be combined with. A referenced role gets no headroom check, since MDAA cannot see what is attached
   * to it.
   */
  private createContainment(
    props: BedrockAgentcoreRuntimeL3ConstructProps,
    runtimeRole: MdaaRole | MdaaRoleRef,
  ): RuntimeContainment | undefined {
    if (props.containment?.enabled === false) {
      if (props.containment.autoContain) {
        throw new Error(
          'containment.autoContain starts the contain runbook, which containment.enabled: false does not create. ' +
            'Remove containment.autoContain, or remove containment.enabled: false.',
        );
      }
      return undefined;
    }

    if (!(runtimeRole instanceof MdaaRole)) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:containmentReferencedRole',
        `Containment targets the referenced execution role ${props.roleArn}. MDAA did not create it, so the ` +
          `managed-policy headroom check is skipped, and contain applies to every user of the role, not only this ` +
          `runtime. Set containment.enabled: false if the role's owner contains it with their own tooling.`,
      );
    }

    const runtimeArn = this.runtime.attrAgentRuntimeArn;
    return new RuntimeContainment(this, 'Containment', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      runtimeName: props.agentRuntimeName,
      runtimeId: this.runtime.attrAgentRuntimeId,
      runtimeArn,
      runtimeEndpointArns: [
        this.defaultEndpointArn,
        ...(this.runtimeEndpoint ? [this.runtimeEndpoint.attrAgentRuntimeEndpointArn] : []),
      ],
      // A session started through the named endpoint is stopped under its name, so it is the default.
      qualifiers: this.sanitizedEndpointName ? [this.sanitizedEndpointName, 'DEFAULT'] : ['DEFAULT'],
      executionRoleArn: this.getRoleArn(runtimeRole),
      maxLifetimeSeconds: props.lifecycleConfiguration?.maxLifetime ?? AGENTCORE_DEFAULT_MAX_LIFETIME_SECONDS,
    });
  }

  /**
   * Validates `containment.autoContain` and creates its rules. Fails synth on a block that starts `contain` on
   * nothing, a denied-calls event source the rule could never see or one the execution role is granted, a
   * GuardDuty signal on a referenced role, alarms a rule could never match, or approvals `aws:approve` would
   * refuse, and warns where a rule works but a human may not hear of a match.
   */
  private createAutoContainment(
    props: BedrockAgentcoreRuntimeL3ConstructProps,
    inputs: {
      autoContain: AutoContainProperty;
      containment: RuntimeContainment;
      executionRoleArn: string;
      /** Unique ID of the created execution role; undefined for a `roleArn` role. */
      executionRoleId?: string;
      /** Actions the created execution role is granted; undefined for a `roleArn` role. */
      executionRoleGrantedActions?: string[];
      notificationTopic?: ITopic;
    },
  ): RuntimeAutoContainment {
    const { autoContain } = inputs;
    validateAutoContainSignals(autoContain, { referencedExecutionRole: inputs.executionRoleId === undefined });
    // aws:approve matches approvers as given, so surrounding spaces from the config are not passed on.
    const approvers = autoContain.approvers?.map(approver => approver.trim());
    validateAutoContainApprovers(approvers);
    validateAutoContainMinApprovals(approvers, autoContain.minRequiredApprovals);
    validateAutoContainAlarms(autoContain.alarms);
    const deniedCalls =
      autoContain.deniedCalls === false ? undefined : this.resolveAutoContainDeniedCalls(autoContain, inputs);
    const guardDuty =
      autoContain.guardDuty && inputs.executionRoleId
        ? {
            executionRoleId: inputs.executionRoleId,
            minSeverity: resolveAutoContainGuardDutyMinSeverity(autoContain.guardDuty.minSeverity),
          }
        : undefined;
    this.addAutoContainWarnings(props, deniedCalls, inputs.notificationTopic);

    return new RuntimeAutoContainment(this, 'AutoContainment', {
      naming: this.props.naming,
      createParams: this.props.createParams,
      createOutputs: this.props.createOutputs,
      runtimeName: props.agentRuntimeName,
      deniedCalls,
      guardDuty,
      alarms: autoContain.alarms,
      approvers,
      minRequiredApprovals: autoContain.minRequiredApprovals,
      containment: inputs.containment,
      notificationTopic: inputs.notificationTopic,
    });
  }

  /**
   * Resolves the denied-calls signal's event sources and fails synth on one the rule could never see or one
   * the execution role is granted. Returns the us-east-1-only sources too, when the Region is unresolved at
   * synth, so the caller can warn.
   */
  private resolveAutoContainDeniedCalls(
    autoContain: AutoContainProperty,
    inputs: { executionRoleArn: string; executionRoleGrantedActions?: string[] },
  ): AutoContainDeniedCallsSignal & { unresolvedRegionSources: string[] } {
    const eventSources = resolveAutoContainEventSources(autoContain.eventSources);
    if (inputs.executionRoleGrantedActions) {
      validateAutoContainPolicyOverlap(eventSources, inputs.executionRoleGrantedActions);
    }
    return {
      executionRoleArn: inputs.executionRoleArn,
      eventSources,
      unresolvedRegionSources: validateAutoContainRegion(eventSources, Stack.of(this).region),
    };
  }

  /**
   * Warns about what `autoContain` cannot check or do at synth: us-east-1-only denied-call sources in a Region
   * not known yet, nobody to notify, an imported topic whose key policy MDAA cannot change, and denied calls
   * matched on a referenced role shared with other users.
   */
  private addAutoContainWarnings(
    props: BedrockAgentcoreRuntimeL3ConstructProps,
    deniedCalls?: { unresolvedRegionSources: string[] },
    notificationTopic?: ITopic,
  ): void {
    const unresolvedRegionSources = deniedCalls?.unresolvedRegionSources ?? [];
    if (unresolvedRegionSources.length > 0) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:autoContainUsEast1OnlySource',
        `containment.autoContain.eventSources lists ${unresolvedRegionSources.join(', ')}, which CloudTrail records ` +
          `only in us-east-1. The stack's Region is not known at synth, so the rule matches them only if it deploys there.`,
      );
    }
    if (!notificationTopic) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:autoContainNoTopic',
        'containment.autoContain has no alarms topic to notify, so containment starts, and waits for approval ' +
          'when approvers are set, without notifying anyone. Add an alarms block with createNotificationTopic ' +
          'or notificationTopicArn.',
      );
    } else if (!props.alarms?.createNotificationTopic && props.alarms?.notificationTopicArn) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:autoContainImportedTopic',
        `containment.autoContain notifies the existing SNS topic ${props.alarms.notificationTopicArn} through a ` +
          `delivery role. If that topic is CMK-encrypted, its key policy must let the role use the key, which ` +
          `MDAA cannot grant for a topic it did not create, or the notifications are dropped.`,
      );
    }
    // The containmentReferencedRole warning already says contain stops every user of the role; this one is
    // about the denied-calls match, which any of those users can trip.
    if (props.roleArn && deniedCalls) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:autoContainReferencedRole',
        `containment.autoContain matches denied calls by the referenced execution role ${props.roleArn}, so a ` +
          `denied call by any user of that role contains it, not only one by this runtime. MDAA cannot see the ` +
          `role's grants either, so make sure it is granted none of the services in eventSources.`,
      );
    }
  }

  /**
   * Imports the topic `alarms.notificationTopicArn` names, once, for every rule that notifies it. Undefined
   * when the alarms block creates its own topic or names none.
   */
  private importNotificationTopic(alarms?: AlarmsConfiguration): ITopic | undefined {
    if (!alarms?.notificationTopicArn || alarms.createNotificationTopic) {
      return undefined;
    }
    return Topic.fromTopicArn(this, 'EventBridgeAlertTopic', alarms.notificationTopicArn);
  }

  private getRoleArn(role: MdaaRole | MdaaRoleRef): string {
    if ('arn' in role && typeof role.arn === 'string') {
      return role.arn;
    }
    return (role as MdaaRole).roleArn;
  }

  private createRuntimeEndpoint(
    endpointConfig: RuntimeEndpointProperty,
    runtimeName: string,
  ): bedrockagentcore.CfnRuntimeEndpoint {
    // Checked against undefined rather than truthiness: an empty string survives the `??` default
    // below and would emit `AgentRuntimeVersion: ""`, which CloudFormation rejects at deploy.
    if (
      endpointConfig.agentRuntimeVersion !== undefined &&
      !/^[1-9]\d{0,4}$/.test(endpointConfig.agentRuntimeVersion)
    ) {
      throw new Error(
        String.raw`Agentcore "runtimeEndpoint.agentRuntimeVersion" must match ^([1-9]\d{0,4})$; received "${endpointConfig.agentRuntimeVersion}".`,
      );
    }

    // The sanitized endpoint name is the qualifier in the `Name` metric dimension
    // (`<runtimeName>::<qualifier>`), so it is retained for the alarms.
    // The cap is passed to sanitizeBedrockAgentcoreName as well as resourceName so it is enforced
    // AFTER the `endpoint_` prefix is prepended (a naming prefix beginning with a non-letter would
    // otherwise push the name past the 48-char EndpointName limit). The AgentCore Harness construct's
    // createHarnessEndpoint applies the same guard.
    const sanitizedEndpointName = sanitizeBedrockAgentcoreName(
      this.props.naming
        .withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_ENDPOINT)
        .resourceName(endpointConfig.name || `${runtimeName}_endpoint`, MAX_RUNTIME_ENDPOINT_NAME_LENGTH),
      'endpoint_',
      MAX_RUNTIME_ENDPOINT_NAME_LENGTH,
    );
    this.sanitizedEndpointName = sanitizedEndpointName;

    // Get endpoint name from config or generate default
    const endpointProps: bedrockagentcore.CfnRuntimeEndpointProps = {
      agentRuntimeId: this.runtime.attrAgentRuntimeId,
      name: sanitizedEndpointName,
      // Optional properties - left undefined when not configured so the synthesized
      // template omits them entirely (matching the prior passthrough behavior).
      description: endpointConfig.description,
      // An explicit config value pins the endpoint to that version. When omitted, default to the
      // runtime's CURRENT version so the named endpoint advances with each redeploy, as the AgentCore
      // Harness construct's endpoint does. Left unset, AgentCore fixes the endpoint at its create-time
      // version and CloudFormation never moves it, so callers using this qualifier keep invoking the
      // original image while DEFAULT serves the new one.
      agentRuntimeVersion: endpointConfig.agentRuntimeVersion ?? this.runtime.attrAgentRuntimeVersion,
    };

    const endpoint = new bedrockagentcore.CfnRuntimeEndpoint(this, 'RuntimeEndpoint', endpointProps);

    endpoint.node.addDependency(this.runtime);

    return endpoint;
  }

  /**
   * Creates the runtime's resource-based policy when `enforceVpcOnly` or `resourcePolicy` is set, and,
   * with `resourcePolicy`, a resource policy on each runtime endpoint (DEFAULT, plus the named endpoint
   * when configured) granting the listed principals invocation through it. AgentCore authorizes each
   * invocation against the endpoint as well as the runtime, so without the endpoint policies a listed
   * principal with no AgentCore identity grant would be refused at the endpoint.
   *
   * Without `resourcePolicy` the runtime policy is the VPC-only policy, unchanged, and no endpoint
   * policy is created.
   */
  private createResourcePolicies(props: BedrockAgentcoreRuntimeL3ConstructProps): void {
    // Each role reference resolves to its role ARN: directly for an arn, through MDAA's role lookup for a name or id.
    const allowPrincipals = props.resourcePolicy
      ? props.roleHelper
          .resolveRoleRefsWithOrdinals(props.resourcePolicy.allowPrincipals, 'InvokePrincipal')
          .map(role => role.arn())
      : undefined;
    if (!props.enforceVpcOnly && !allowPrincipals) {
      return;
    }
    if (props.enforceVpcOnly && !props.networkConfiguration.vpcId) {
      throw new Error(
        'networkConfiguration.vpcId is required when enforceVpcOnly is true. The VPC ID is used to restrict invocations to traffic originating from your VPC.',
      );
    }
    const runtimeArn = this.runtime.attrAgentRuntimeArn;
    const resourcePolicy = createAgentCoreResourcePolicy(this, 'ResourcePolicy', {
      resourceArn: runtimeArn,
      vpcId: props.enforceVpcOnly ? props.networkConfiguration.vpcId : undefined,
      allowPrincipals,
    });
    resourcePolicy.addResourceDependency(this.runtime);

    if (!allowPrincipals) {
      return;
    }
    // DEFAULT exists as soon as the runtime does; the named endpoint's ARN attribute orders its policy after it.
    const defaultEndpointPolicy = createAgentCoreEndpointResourcePolicy(this, 'DefaultEndpointResourcePolicy', {
      endpointArn: this.defaultEndpointArn,
      allowPrincipals,
    });
    defaultEndpointPolicy.addResourceDependency(this.runtime);
    if (this.runtimeEndpoint) {
      createAgentCoreEndpointResourcePolicy(this, 'RuntimeEndpointResourcePolicy', {
        endpointArn: this.runtimeEndpoint.attrAgentRuntimeEndpointArn,
        allowPrincipals,
      });
    }
  }

  /**
   * True when the runtime is on the JWT path (whose callers have no IAM identity for a policy to
   * name) or lists its SigV4 callers in `resourcePolicy.allowPrincipals`.
   */
  private invokersRestrictedOrJwt(props: BedrockAgentcoreRuntimeL3ConstructProps): boolean {
    const jwtConfigured = !!(
      props.authorizerConfiguration && resolveJwtAuthorizerConfig(props.authorizerConfiguration)
    );
    return jwtConfigured || !!props.resourcePolicy?.allowPrincipals?.length;
  }

  /**
   * Warns when a SigV4 runtime has no principal restriction from MDAA at all: no
   * `resourcePolicy.allowPrincipals`, and no MDAA-created VPC endpoint whose policy could name callers.
   * The endpoint-created case with a wildcard endpoint principal is warned in {@link createVpcEndpoint}.
   */
  private warnIfInvokersUnrestricted(props: BedrockAgentcoreRuntimeL3ConstructProps): void {
    if (this.invokersRestrictedOrJwt(props) || props.networkConfiguration.vpcEndpoint) {
      return;
    }
    Annotations.of(this).addWarningV2(
      '@aws-mdaa/bedrock-agentcore-runtime:noInvokePrincipalRestriction',
      `No principal restriction applies to this SigV4 (IAM) runtime: resourcePolicy.allowPrincipals is not set, ` +
        `and MDAA creates no VPC endpoint whose policy could name callers. Any principal whose identity policy ` +
        `grants InvokeAgentRuntime on this runtime can invoke it. Set resourcePolicy.allowPrincipals to the caller ` +
        `role ARNs.`,
    );
  }

  /**
   * Creates the AgentCore interface VPC endpoint when networkConfiguration.vpcEndpoint
   * is configured. The endpoint provides VPC-resident callers a private invocation path
   * and is required for enforceVpcOnly to be satisfiable (the resource policy's
   * aws:SourceVpc condition only exists on requests arriving through a VPC endpoint).
   */
  private createVpcEndpoint(props: BedrockAgentcoreRuntimeL3ConstructProps): void {
    const vpcEndpointConfig = props.networkConfiguration.vpcEndpoint;

    if (!vpcEndpointConfig) {
      // enforceVpcOnly without an endpoint in the VPC leaves the runtime uninvokable -
      // surface this at synth time for users relying on an out-of-band endpoint.
      if (props.enforceVpcOnly) {
        Annotations.of(this).addWarningV2(
          '@aws-mdaa/bedrock-agentcore-runtime:enforceVpcOnlyWithoutVpcEndpoint',
          `enforceVpcOnly is enabled but networkConfiguration.vpcEndpoint is not configured. ` +
            `Ensure a bedrock-agentcore interface VPC endpoint exists in ${props.networkConfiguration.vpcId} ` +
            `(e.g., created by LZA or a central networking team), or the runtime will not be invokable.`,
        );
      }
      return;
    }

    if (!props.networkConfiguration.vpcId) {
      throw new Error(
        'networkConfiguration.vpcId is required when networkConfiguration.vpcEndpoint is configured. ' +
          'The VPC ID identifies the VPC in which the AgentCore interface endpoint is created.',
      );
    }

    // A wildcard endpoint-policy principal is required for JWT/OAuth callers (no IAM
    // identity for the policy to match), but a SigV4 runtime can and should name its
    // caller roles. resourcePolicy.allowPrincipals does not lift this warning: the endpoint
    // serves every runtime in the VPC, and the list restricts only this one.
    const jwtConfigured = !!(
      props.authorizerConfiguration && resolveJwtAuthorizerConfig(props.authorizerConfiguration)
    );
    if (!jwtConfigured && !vpcEndpointConfig.endpointPolicy?.allowPrincipals?.length) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-runtime:vpcEndpointWildcardPrincipal',
        `The AgentCore VPC endpoint policy allows any principal ("*") because ` +
          `networkConfiguration.vpcEndpoint.endpointPolicy.allowPrincipals is not set. ` +
          `This runtime uses SigV4 (IAM) inbound auth, so set allowPrincipals to the caller role ARNs ` +
          `for least-privilege endpoint access. The wildcard is only required for JWT/OAuth callers.`,
      );
    }

    const endpoints = createAgentCoreVpcEndpoint(this, 'VpcEndpoint', {
      vpcId: props.networkConfiguration.vpcId,
      subnetIds: props.networkConfiguration.subnets,
      ingressSecurityGroupIds: props.networkConfiguration.securityGroups,
      vpcEndpointConfig: vpcEndpointConfig,
      naming: this.props.naming,
    });

    new MdaaParamAndOutput(this, {
      resourceType: 'vpc-endpoint',
      resourceId: 'agentcore',
      name: 'id',
      value: endpoints.agentCoreEndpoint.vpcEndpointId,
      ...this.props,
    });
  }

  private createLogProtection(props: BedrockAgentcoreRuntimeL3ConstructProps): void {
    const stack = Stack.of(this);

    // Always create KMS key - data protection implies encryption
    const kmsKey = new MdaaKmsKey(this, 'LogGroupKmsKey', {
      alias: `agentcore-runtime-logs-${props.agentRuntimeName}`,
      description: `KMS key for AgentCore Runtime log group encryption: ${props.agentRuntimeName}`,
      naming: this.props.naming,
    });
    // Expose the key so a created alarm notification topic can reuse it.
    this.logGroupKmsKey = kmsKey;

    // Grant CloudWatch Logs service permission to use the key
    kmsKey.addToResourcePolicy(
      new PolicyStatement({
        sid: 'AllowCloudWatchLogsEncryption',
        effect: Effect.ALLOW,
        resources: ['*'],
        actions: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'],
        principals: [new ServicePrincipal(`logs.${stack.region}.amazonaws.com`)],
        conditions: {
          ArnLike: {
            'kms:EncryptionContext:aws:logs:arn': `arn:${stack.partition}:logs:${stack.region}:${stack.account}:*`,
          },
        },
      }),
    );

    // Build the always-on data protection policy (built-in identifier floor plus any additions)
    const dataProtectionPolicy = buildDataProtectionPolicy('agentcore-runtime-data-protection', props.dataProtection);

    // Create Custom Resource that discovers the service-created log groups
    // and applies CMK encryption, retention, and data protection after the runtime exists
    const runtimeId = this.runtime.attrAgentRuntimeId;
    const logProtection = createAgentCoreLogProtection(this, 'LogProtection', {
      runtimeId: runtimeId,
      kmsKey: kmsKey,
      retentionDays: props.logRetentionDays,
      dataProtectionPolicy: dataProtectionPolicy,
      naming: this.props.naming,
      expectedEndpointNames: this.sanitizedEndpointName ? [this.sanitizedEndpointName] : undefined,
    });

    // Ensure the Custom Resource runs after the runtime is created
    logProtection.node.addDependency(this.runtime);

    // Also depend on the runtime endpoint when one is configured. The service creates
    // a per-endpoint log group; depending on the endpoint resource narrows the window
    // in which the Custom Resource could run before that log group exists.
    if (this.runtimeEndpoint) {
      logProtection.node.addDependency(this.runtimeEndpoint);
    }
  }

  private storeSSMParameters(runtimeName: string): void {
    const fullRuntimeName = this.props.naming.resourceName(runtimeName);

    // Store runtime ARN
    new MdaaParamAndOutput(this, {
      resourceType: 'agentRuntime',
      resourceId: runtimeName,
      name: 'arn',
      value: this.runtime.attrAgentRuntimeArn,
      ...this.props,
    });

    // Store runtime ID
    new MdaaParamAndOutput(this, {
      resourceType: 'agentRuntime',
      resourceId: runtimeName,
      name: 'id',
      value: this.runtime.attrAgentRuntimeId,
      ...this.props,
    });

    // Store runtime name
    new MdaaParamAndOutput(this, {
      resourceType: 'agentRuntime',
      resourceId: runtimeName,
      name: 'name',
      value: fullRuntimeName,
      ...this.props,
    });

    // Store endpoint information if endpoint exists
    if (this.runtimeEndpoint) {
      new MdaaParamAndOutput(this, {
        resourceType: 'agentRuntimeEndpoint',
        resourceId: runtimeName,
        name: 'arn',
        value: this.runtimeEndpoint.attrAgentRuntimeEndpointArn,
        ...this.props,
      });

      new MdaaParamAndOutput(this, {
        resourceType: 'agentRuntimeEndpoint',
        resourceId: runtimeName,
        name: 'id',
        value: this.runtimeEndpoint.attrId,
        ...this.props,
      });
    }
  }
}
