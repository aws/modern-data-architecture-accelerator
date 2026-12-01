/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';

/**
 * Resource-based policy settings for the runtime: which IAM roles may invoke it.
 *
 * Use cases: Restricting a SigV4 runtime to its one orchestrator or pipeline role; principal control when
 * the bedrock-agentcore VPC endpoint is owned by someone else (LZA, a central networking team)
 *
 * AWS: Bedrock AgentCore resource-based policies on the runtime and its endpoints
 *
 * Validation: allowPrincipals required, at least one role reference; not allowed with authorizerConfiguration
 */
export interface RuntimeResourcePolicyProperty {
  /**
   * The IAM roles allowed to invoke this runtime over SigV4, as MDAA role references (`arn`, `name`, `id`, or
   * `id: generated-role-id:<name>` for a role a roles module generates). MDAA resolves each to its role ARN and
   * names it in the runtime's resource policy and in a resource policy on each of its endpoints (DEFAULT and,
   * when configured, `runtimeEndpoint`), granting InvokeAgentRuntime and InvokeAgentRuntimeWithWebSocketStream,
   * so a listed role needs no AgentCore grant in its identity policy. A permissions boundary or session policy
   * on a listed role still caps those grants and must allow the two actions. A Deny refuses every invoke action
   * (InvokeAgentRuntime*) to any other principal, whatever its identity policy grants, including operator and
   * break-glass roles: list any role that must still invoke the runtime. Other runtime actions, such as
   * StopRuntimeSession, stay governed by identity policies. Command, shell and user-id actions are not granted;
   * a listed break-glass role that needs them brings its own identity grant.
   *
   * An `arn` names the role ARN exactly, in its own case and with its path, never an assumed-role session ARN:
   * `aws:PrincipalArn` carries the role ARN for a session, so a session ARN never matches. Deploy the listed
   * roles before the runtime. A `name` or `id` (including `generated-role-id:`) is looked up in the deploying
   * account; a role in another account must be listed by `arn`, and is then granted cross-account invocation. Not
   * allowed with
   * `authorizerConfiguration`: OAuth/JWT callers carry no IAM principal, so the Deny would refuse every one of
   * them.
   *
   * Use cases: Only the orchestrator's invoker role may invoke the runtime; principal control without an
   * MDAA-created VPC endpoint
   *
   * AWS: `Principal` of the runtime and endpoint resource policies; `aws:PrincipalArn` with `ArnNotEquals`
   *
   * Validation: Required; MdaaRoleRef[]; at least one; each names an arn, name or id; an arn must be an IAM role
   * ARN (`arn:<partition>:iam::<account>:role/...`) or an `ssm:` reference, never an `sts` assumed-role ARN; no
   * wildcards
   *
   * @minItems 1
   **/
  readonly allowPrincipals: MdaaRoleRef[];
}

/**
 * IAM role ARN, optionally with a path; no wildcards. The partition and account fields are only required to
 * be present, so placeholder values a config resolves to (in tests, say) still pass.
 */
const IAM_ROLE_ARN = /^arn:[^:\s]+:iam::[^:\s]+:role\/[^*?\s]+$/;

/** A CDK string token or a CloudFormation dynamic reference: a part of a value known only at deploy. */
const DEPLOY_TIME_PART = /\$\{Token\[[^\]]*\]\}|\{\{resolve:[^}]*\}\}/g;

/** A value that is exactly one deploy-time part: a reference to a whole role ARN. */
const WHOLE_DEPLOY_TIME_REFERENCE = new RegExp(`^(?:${DEPLOY_TIME_PART.source})$`);

/** An IAM role unique ID. */
const ROLE_UNIQUE_ID = /^AROA[A-Z0-9]{8,}$/;

/** True when any part of the value is known only at deploy time. */
function isDeployTime(value: string): boolean {
  return new RegExp(DEPLOY_TIME_PART.source).test(value);
}

/**
 * Rejects a `resourcePolicy` that cannot do what it says: one set on a JWT runtime, a reference naming no
 * role, or a role ARN that can never match `aws:PrincipalArn` (a session ARN, a wildcard, or anything that is
 * not an IAM role ARN). A part known only at deploy time (an `ssm:` reference or a CDK token) stands in for one
 * ARN field, so `arn:${partition}:iam::${account}:root` is still rejected; an ARN that is wholly one such part
 * is accepted as a reference to a role ARN. A `name` or `id` is resolved to the role's ARN at deploy time.
 *
 * @throws Error naming the offending property and entry
 */
export function validateRuntimeResourcePolicy(
  resourcePolicy: RuntimeResourcePolicyProperty | undefined,
  hasAuthorizerConfiguration: boolean,
): void {
  if (!resourcePolicy) {
    return;
  }
  if (hasAuthorizerConfiguration) {
    throw new Error(
      'resourcePolicy.allowPrincipals cannot be combined with authorizerConfiguration. OAuth/JWT callers carry no ' +
        'IAM principal ARN, so the principal Deny would refuse every one of them. Remove resourcePolicy, or remove ' +
        'authorizerConfiguration to use SigV4 (IAM) inbound auth.',
    );
  }
  if (!resourcePolicy.allowPrincipals?.length) {
    throw new Error('resourcePolicy.allowPrincipals must name at least one IAM role.');
  }
  resourcePolicy.allowPrincipals.forEach((roleRef, index) => {
    const where = `resourcePolicy.allowPrincipals[${index}]`;
    if (!roleRef.arn && !roleRef.name && !roleRef.id) {
      throw new Error(`${where} must name the role by arn, name or id.`);
    }
    for (const [field, value] of Object.entries({ name: roleRef.name, id: roleRef.id })) {
      // A Principal element and ArnNotEquals both compare exactly, so a wildcard would never match a caller.
      if (value && /[*?]/.test(value.replace(DEPLOY_TIME_PART, ''))) {
        throw new Error(`${where}.${field} contains a wildcard ("${value}"). Name one role.`);
      }
    }
    // A literal name or id is resolved by IAM lookup, so a shape IAM can never match would only fail at deploy.
    if (roleRef.name && !isDeployTime(roleRef.name) && /[:/]/.test(roleRef.name)) {
      throw new Error(
        `${where}.name must be a role name with no path ("${roleRef.name}"). List a role ARN, or a path, under arn.`,
      );
    }
    if (roleRef.id && !isDeployTime(roleRef.id) && !ROLE_UNIQUE_ID.test(roleRef.id)) {
      throw new Error(
        `${where}.id must be a role unique ID (AROA...) or generated-role-id:<name>; received "${roleRef.id}".`,
      );
    }
    if (roleRef.arn) {
      validateRoleArn(roleRef.arn, `${where}.arn`);
    }
  });
}

function validateRoleArn(arn: string, where: string): void {
  if (arn.includes(':assumed-role/')) {
    throw new Error(
      `${where} is an assumed-role session ARN ("${arn}"). aws:PrincipalArn carries the role ARN ` +
        '(arn:<partition>:iam::<account>:role/<name>) for a session, so a session ARN never matches. List the role ARN.',
    );
  }
  // Each deploy-time part becomes one placeholder field, so the literal skeleton can still be checked.
  const skeleton = arn.replace(DEPLOY_TIME_PART, 'resolved');
  if (/[*?]/.test(skeleton)) {
    throw new Error(`${where} contains a wildcard ("${arn}"). List exact role ARNs.`);
  }
  if (!WHOLE_DEPLOY_TIME_REFERENCE.test(arn) && !IAM_ROLE_ARN.test(skeleton)) {
    throw new Error(
      `${where} must be an IAM role ARN (arn:<partition>:iam::<account>:role/<name>) or an ssm: reference to one, ` +
        `with no wildcards; received "${arn}".`,
    );
  }
}
