/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { buildGuardrailEnforcementStatement, buildGuardrailUseStatements } from '@aws-mdaa/agentcore-shared';
import { GUARDRAIL_ARN_PATTERN, GUARDRAIL_VERSION_PATTERN } from '@aws-mdaa/ai-helper';
import { isUnresolvedAtSynth } from '@aws-mdaa/construct';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

/** Container variable carrying {@link RuntimeGuardrailProperty.guardrailArn}. */
export const GUARDRAIL_IDENTIFIER_ENV_VAR = 'BEDROCK_GUARDRAIL_IDENTIFIER';

/** Container variable carrying {@link RuntimeGuardrailProperty.version}. */
export const GUARDRAIL_VERSION_ENV_VAR = 'BEDROCK_GUARDRAIL_VERSION';

// IAM grants on a KMS key name the key ARN; an alias ARN does not authorize use of the key.
const KMS_KEY_ARN_PATTERN = /^arn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:key\/[a-zA-Z0-9-]+$/;

/**
 * Bedrock Guardrail the agent's model calls go through. MDAA passes the guardrail to the container as
 * `BEDROCK_GUARDRAIL_IDENTIFIER` and `BEDROCK_GUARDRAIL_VERSION`, grants the execution role what a
 * model call through the guardrail needs, and by default denies the role's `InvokeModel` and
 * `InvokeModelWithResponseStream` calls (which include Converse) that do not name it. The agent still
 * passes the guardrail on each call (for example Strands
 * `BedrockModel(guardrail_id=..., guardrail_version=...)`); the Deny is what makes skipping it fail for
 * calls made with the execution role's credentials. It does not stop a caller excluding parts of a
 * prompt from evaluation with guardrail input tags.
 *
 * Use cases: Mandatory content filtering for an agent's model calls; Denying model calls that drop the
 * guardrail, whether from agent code or from model-generated code using the role's credentials
 *
 * AWS: Bedrock Guardrails; IAM `bedrock:GuardrailIdentifier` condition key
 *
 * Validation: guardrailArn and version are required; enforce requires an MDAA-created execution role
 */
export interface RuntimeGuardrailProperty {
  /**
   * Unversioned ARN of the guardrail, for example the `guardrail/<name>/arn` SSM parameter a
   * bedrock-builder module publishes. Passed as `BEDROCK_GUARDRAIL_IDENTIFIER`: the ARN rather than
   * the guardrail id, because the enforcement condition compares against the ARN.
   *
   * Use cases: Guardrail from a bedrock-builder module in an earlier domain; Externally created guardrail
   *
   * AWS: guardrailIdentifier of the Converse / InvokeModel guardrail configuration
   *
   * Validation: Required; String; arn:<partition>:bedrock:<region>:<account>:guardrail/<id>, with no version suffix
   **/
  readonly guardrailArn: string;
  /**
   * Guardrail version the agent uses: a version number, for example the `guardrail/<name>/version`
   * SSM parameter a bedrock-builder guardrail with `versionPublishing` publishes, or `DRAFT`. Passed as
   * `BEDROCK_GUARDRAIL_VERSION`. Prefer a number: `DRAFT` is mutable, so anyone allowed to update the
   * guardrail changes what this agent is filtered by. Write `DRAFT` literally; any other value,
   * including an SSM reference, is treated as a number.
   *
   * A reference to a published version is read at deploy: a new guardrail version reaches this agent,
   * and its enforcement condition, when this module redeploys (see `enforce` for what that means for
   * earlier runtime versions).
   *
   * Use cases: Pinning the agent to a reviewed guardrail configuration
   *
   * AWS: guardrailVersion of the Converse / InvokeModel guardrail configuration
   *
   * Validation: Required; String; DRAFT or a version number 1-99999999
   **/
  readonly version: string;
  /**
   * KMS key the guardrail is encrypted with: the key the owning bedrock-builder module creates (its
   * `kms/arn` SSM parameter), or the key its `kmsKeyArn` names. Grants the execution role
   * `kms:Decrypt` and `kms:DescribeKey` on it, only through Bedrock in this Region
   * (`kms:ViaService`). Every bedrock-builder guardrail is CMK-encrypted, and model calls through a
   * CMK-encrypted guardrail fail without this grant.
   *
   * Use cases: Using a CMK-encrypted guardrail during inference
   *
   * AWS: KMS key of the Bedrock guardrail
   *
   * Validation: Optional; String; KMS key ARN (arn:<partition>:kms:<region>:<account>:key/<id>), not an alias
   **/
  readonly kmsKeyArn?: string;
  /**
   * Guardrail profile id of a guardrail that uses the Standard safeguard tier, for example
   * `us.guardrail.v1:0`: the guardrail's own `crossRegionProfileId`, which a Standard-tier
   * `bedrock-builder` guardrail publishes as `guardrail/<name>/profile-id`. Grants `bedrock:ApplyGuardrail`
   * on the profile in every Region, which model calls through a cross-Region guardrail need. Required for
   * a Standard-tier guardrail. It is read when this module deploys, so redeploy it after the guardrail's
   * tier or profile changes.
   *
   * Use cases: Applying a multilingual Standard-tier guardrail to an agent's model calls; Prompt leakage
   * detection on an agent's prompts
   *
   * AWS: Bedrock guardrail profile
   *
   * Validation: Optional; String; guardrail profile id such as us.guardrail.v1:0
   **/
  readonly crossRegionProfileId?: string;
  /**
   * Adds an explicit Deny on `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`
   * (which also govern Converse and ConverseStream) to the execution role, unless the request names
   * this guardrail and version. Agent code that drops the guardrail, or model-generated code calling
   * Bedrock with the role's credentials, then gets AccessDenied rather than an unfiltered response.
   *
   * It fails closed: a call naming any other guardrail or version is denied, so the agent stops
   * answering rather than answering unfiltered. Agent code that calls `RetrieveAndGenerate`,
   * `InvokeAgent` or `InvokeInlineAgent` breaks, because some of their internal model calls carry no
   * guardrail; use `Retrieve` plus the agent's own guarded model call instead. Requires an execution
   * role created by this module (no `roleArn`).
   *
   * The Deny is on the execution role every runtime version shares, so it applies to all of them at
   * once, while each runtime version keeps the container variables it was created with. Turning it on,
   * or changing `version`, therefore denies sessions still on an earlier runtime version and an endpoint
   * pinned with `runtimeEndpoint.agentRuntimeVersion`, until they move to the new runtime version.
   *
   * Use cases: Making the guardrail mandatory rather than advisory
   *
   * AWS: IAM Deny with a `bedrock:GuardrailIdentifier` StringNotEquals condition
   *
   * Validation: Optional; Boolean; true requires that roleArn is not set
   * @default true
   **/
  readonly enforce?: boolean;
}

/**
 * Rejects a guardrail configuration that would deploy but fail every model call, or quietly not enforce:
 * a versioned or malformed ARN, an invalid version, container variables that would disagree with the
 * guardrail, or enforcement on a role this module cannot attach a policy to.
 */
export function validateRuntimeGuardrail(props: {
  readonly guardrail: RuntimeGuardrailProperty;
  readonly environmentVariables?: { [key: string]: string };
  readonly roleArn?: string;
}): void {
  const { guardrail } = props;
  if (!isUnresolvedAtSynth(guardrail.guardrailArn) && !GUARDRAIL_ARN_PATTERN.test(guardrail.guardrailArn)) {
    throw new Error(
      `guardrail.guardrailArn must be an unversioned guardrail ARN ` +
        `(arn:<partition>:bedrock:<region>:<account>:guardrail/<id>), got '${guardrail.guardrailArn}'. ` +
        'Set the version in guardrail.version.',
    );
  }
  if (!isUnresolvedAtSynth(guardrail.version) && !GUARDRAIL_VERSION_PATTERN.test(guardrail.version)) {
    throw new Error(`guardrail.version must be DRAFT or a version number, got '${guardrail.version}'.`);
  }
  const { kmsKeyArn } = guardrail;
  if (kmsKeyArn !== undefined && !isUnresolvedAtSynth(kmsKeyArn) && !KMS_KEY_ARN_PATTERN.test(kmsKeyArn)) {
    throw new Error(
      `guardrail.kmsKeyArn must be a KMS key ARN (arn:<partition>:kms:<region>:<account>:key/<id>), got ` +
        `'${kmsKeyArn}'. An alias does not authorize use of the key.`,
    );
  }
  const conflicting = [GUARDRAIL_IDENTIFIER_ENV_VAR, GUARDRAIL_VERSION_ENV_VAR].filter(
    name => props.environmentVariables?.[name] !== undefined,
  );
  if (conflicting.length > 0) {
    throw new Error(
      `environmentVariables sets ${conflicting.join(' and ')}, which guardrail sets. Remove them from ` +
        'environmentVariables so the agent and the enforcement condition cannot name different guardrails.',
    );
  }
  if (props.roleArn && guardrail.enforce !== false) {
    throw new Error(
      'guardrail.enforce requires an execution role created by this module, but roleArn is set. Remove ' +
        'roleArn, or set guardrail.enforce: false and add the guardrail permissions and Deny to that role yourself.',
    );
  }
}

/** The container variables naming the guardrail. */
export function buildGuardrailEnvironmentVariables(guardrail: RuntimeGuardrailProperty): { [key: string]: string } {
  return {
    [GUARDRAIL_IDENTIFIER_ENV_VAR]: guardrail.guardrailArn,
    [GUARDRAIL_VERSION_ENV_VAR]: guardrail.version,
  };
}

/**
 * Execution-role statements for the guardrail: the grants a model call through it needs, and unless
 * `enforce` is false, the Deny on model calls that do not name it. The Deny's value is built from the
 * same two fields the container variables carry, so the two cannot disagree.
 */
export function buildRuntimeGuardrailStatements(
  scope: Construct,
  guardrail: RuntimeGuardrailProperty,
): PolicyStatement[] {
  const useStatements = buildGuardrailUseStatements(scope, {
    guardrailArn: guardrail.guardrailArn,
    kmsKeyArn: guardrail.kmsKeyArn,
    crossRegionProfileId: guardrail.crossRegionProfileId,
  });
  if (guardrail.enforce === false) {
    return useStatements;
  }
  return [
    ...useStatements,
    buildGuardrailEnforcementStatement({ guardrailArn: guardrail.guardrailArn, guardrailVersion: guardrail.version }),
  ];
}
