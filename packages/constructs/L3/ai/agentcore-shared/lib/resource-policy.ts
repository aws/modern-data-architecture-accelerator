/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { CfnResource } from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface CreateAgentCoreResourcePolicyProps {
  readonly resourceArn: string;
  readonly vpcId: string;
  /**
   * Actions the two VPC Deny statements cover. Defaults to {@link ALL_RUNTIME_INVOKE_ACTIONS}.
   * Set it only for a resource type other than a Runtime, such as a Gateway; on a Runtime, any
   * invoke action left out is not held to the VPC for a same-account IAM caller whose identity
   * policy grants it. Setting it requires `allowActions` too, so widening the Denies can never widen the
   * `Principal: "*"` Allow. Must not be empty. jsii does not allow a readonly array here, so pass
   * a copy of a library default, e.g. `[...ALL_RUNTIME_INVOKE_ACTIONS]`.
   */
  readonly denyActions?: string[];
  /**
   * Actions the `AllowVpcOnly` statement grants. Defaults to {@link DEFAULT_ALLOW_ACTIONS};
   * required when `denyActions` is set. Must not be empty, and every action must be covered by
   * the Deny list (equal to an entry, or matched by an entry's trailing `*`), so no granted
   * action escapes the VPC requirement for same-account IAM callers.
   */
  readonly allowActions?: string[];
}

/**
 * Every AgentCore Runtime invoke action, used where a policy restricts rather than grants: the two
 * VPC Deny statements of the VPC-only resource policy, and the VPC endpoint policy.
 *
 * The wildcard covers all six invoke actions: InvokeAgentRuntime, InvokeAgentRuntimeCommand,
 * InvokeAgentRuntimeCommandShell, InvokeAgentRuntimeForUser, and the two WebSocket-stream
 * variants. On a Deny it holds every one of them, including actions AWS adds later, to the VPC.
 * On the endpoint policy it is safe because an endpoint policy is a ceiling and grants nothing
 * on its own, so a caller still needs an identity or resource-policy grant; narrowing it would
 * only block a principal that was legitimately granted command access.
 *
 * Never use it on an Allow with `Principal: "*"`: that would grant command execution, an
 * interactive shell into live sessions, and user-id delegation to every caller in the VPC.
 * Use {@link DEFAULT_ALLOW_ACTIONS} there.
 */
export const ALL_RUNTIME_INVOKE_ACTIONS: readonly string[] = Object.freeze(['bedrock-agentcore:InvokeAgentRuntime*']);

/**
 * AgentCore Runtime invoke actions the VPC-only resource policy's `AllowVpcOnly` statement grants:
 * invocation over HTTP and over a WebSocket stream.
 *
 * Deliberately excludes InvokeAgentRuntimeCommand and InvokeAgentRuntimeCommandShell (command
 * execution and an interactive shell inside a live session's microVM) and the two `*ForUser`
 * user-id delegation actions. A caller that needs those must hold its own identity-policy grant,
 * such as a dedicated break-glass role.
 */
export const DEFAULT_ALLOW_ACTIONS: readonly string[] = Object.freeze([
  'bedrock-agentcore:InvokeAgentRuntime',
  'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream',
]);

/**
 * Default AgentCore Gateway invoke action, used to scope the Gateway interface VPC endpoint policy.
 *
 * The Gateway endpoint (`bedrock-agentcore.gateway`) carries only gateway data-plane traffic — a
 * session invoking its MCP tools. Management calls go to the separate `bedrock-agentcore-control`
 * service, so a single `InvokeGateway` action fully scopes the endpoint without denying any legitimate
 * traffic. Unlike {@link ALL_RUNTIME_INVOKE_ACTIONS} this needs no wildcard: `InvokeGateway` is the sole data-plane
 * action and was e2e-confirmed as the precise governing action (allow → gateway tools load, explicit
 * deny → the harness's MCP client fails to start). Kept alongside {@link ALL_RUNTIME_INVOKE_ACTIONS} so both
 * AgentCore endpoint policies (Runtime data plane, Gateway data plane) live in one place and stay in sync.
 */
export const DEFAULT_GATEWAY_ACTIONS: readonly string[] = Object.freeze(['bedrock-agentcore:InvokeGateway']);

/**
 * Creates a resource-based policy on an AgentCore resource restricting
 * invocations to VPC-only traffic. Uses the native
 * `AWS::BedrockAgentCore::ResourcePolicy` CloudFormation resource so the
 * policy lifecycle is managed by CloudFormation.
 *
 * The Allow (`AllowVpcOnly`) is `Principal: "*"`. It is the only grant an
 * OAuth/JWT caller has. For a same-account IAM (SigV4) caller, AgentCore also
 * authorizes the call against the runtime endpoint, which carries no resource
 * policy, so a caller with no AgentCore identity grant is refused there and
 * never reaches the Allow. The Allow does cover an IAM caller whose identity
 * policy grants the runtime's endpoints (`<runtime ARN>/runtime-endpoint/*`)
 * but not the runtime itself: it supplies the runtime half of that grant. It is
 * therefore limited to {@link DEFAULT_ALLOW_ACTIONS} by default, not the
 * invoke wildcard.
 *
 * The Allow cannot keep out a same-account IAM caller its identity policy
 * already authorizes, so it is paired with two explicit Deny statements over
 * every invoke action ({@link ALL_RUNTIME_INVOKE_ACTIONS}), per the AgentCore security
 * guidance:
 *
 * - DenyWrongVpc: fires when the request carries an aws:SourceVpc that is not
 *   the configured VPC (caller came through a VPC endpoint in another VPC).
 * - DenyNoVpc: fires when the request has no aws:SourceVpc at all (caller did
 *   not traverse any VPC endpoint — e.g., over the public endpoint).
 *
 * Both Denies carry BoolIfExists aws:ViaAWSService=false so AWS services
 * calling on the customer's behalf (whose requests do not traverse the
 * customer's VPC endpoint) are not blocked. BoolIfExists rather than Bool
 * because OAuth callers lack the key entirely and plain Bool would not
 * evaluate.
 *
 * Works for any AgentCore resource type that supports the resource policy
 * (Runtime, Gateway).
 */
export function createAgentCoreResourcePolicy(
  scope: Construct,
  id: string,
  props: CreateAgentCoreResourcePolicyProps,
): CfnResource {
  const { allowActions, denyActions } = resolvePolicyActions(props);

  const policyDocument = {
    Version: '2012-10-17',
    Statement: [
      buildAllowStatement(props.resourceArn, props.vpcId, allowActions),
      ...buildDenyStatements(props.resourceArn, props.vpcId, denyActions),
    ],
  };

  return new CfnResource(scope, id, {
    type: 'AWS::BedrockAgentCore::ResourcePolicy',
    properties: {
      ResourceArn: props.resourceArn,
      Policy: JSON.stringify(policyDocument),
    },
  });
}

const ERROR_PREFIX = 'createAgentCoreResourcePolicy:';

/**
 * Applies the defaults and rejects action lists that would weaken the policy: a Deny list set
 * without an explicit Allow list, an empty list, or an Allow action the Denies do not cover.
 */
function resolvePolicyActions(props: CreateAgentCoreResourcePolicyProps): {
  allowActions: readonly string[];
  denyActions: readonly string[];
} {
  if (props.denyActions !== undefined && props.allowActions === undefined) {
    throw new Error(
      `${ERROR_PREFIX} allowActions is required when denyActions is set. The Allow statement names ` +
        'Principal "*", so it must not inherit the Deny statements\' action list.',
    );
  }
  if (props.denyActions?.length === 0 || props.allowActions?.length === 0) {
    throw new Error(`${ERROR_PREFIX} denyActions and allowActions must be non-empty when set.`);
  }
  const denyActions = props.denyActions ?? ALL_RUNTIME_INVOKE_ACTIONS;
  const allowActions = props.allowActions ?? DEFAULT_ALLOW_ACTIONS;
  const uncovered = allowActions.filter(action => !isCoveredBy(action, denyActions));
  if (uncovered.length > 0) {
    throw new Error(
      `${ERROR_PREFIX} allowActions ${uncovered.join(', ')} not covered by denyActions ` +
        `(${denyActions.join(', ')}), so same-account IAM callers would not be held to the VPC for them.`,
    );
  }
  return { allowActions, denyActions };
}

/**
 * True when `action` equals a Deny entry, or starts with the prefix before a Deny entry's trailing
 * `*`. IAM action names are case-insensitive, so the comparison is too.
 */
function isCoveredBy(action: string, denyActions: readonly string[]): boolean {
  const candidate = action.toLowerCase();
  return denyActions.some(deny => {
    const pattern = deny.toLowerCase();
    return pattern.endsWith('*') ? candidate.startsWith(pattern.slice(0, -1)) : candidate === pattern;
  });
}

function buildAllowStatement(resourceArn: string, vpcId: string, actions: readonly string[]) {
  return {
    Sid: 'AllowVpcOnly',
    Effect: 'Allow',
    Principal: '*',
    Action: [...actions],
    Resource: resourceArn,
    Condition: {
      StringEquals: {
        'aws:SourceVpc': vpcId,
      },
    },
  };
}

function buildDenyStatements(resourceArn: string, vpcId: string, actions: readonly string[]) {
  // Both Denies exempt requests AWS services make on the caller's behalf (see the function doc).
  const serviceExemption = { BoolIfExists: { 'aws:ViaAWSService': 'false' } };
  return [
    {
      Sid: 'DenyWrongVpc',
      Effect: 'Deny',
      Principal: '*',
      Action: [...actions],
      Resource: resourceArn,
      Condition: {
        StringNotEqualsIfExists: {
          'aws:SourceVpc': vpcId,
        },
        Null: {
          'aws:SourceVpc': 'false',
        },
        ...serviceExemption,
      },
    },
    {
      Sid: 'DenyNoVpc',
      Effect: 'Deny',
      Principal: '*',
      Action: [...actions],
      Resource: resourceArn,
      Condition: {
        Null: {
          'aws:SourceVpc': 'true',
        },
        ...serviceExemption,
      },
    },
  ];
}
