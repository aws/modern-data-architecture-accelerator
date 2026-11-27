/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { GUARDRAIL_DRAFT_VERSION, GUARDRAIL_PROFILE_ID_PATTERN } from '@aws-mdaa/ai-helper';
import { isUnresolvedAtSynth } from '@aws-mdaa/construct';
import { Stack } from 'aws-cdk-lib';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

/**
 * The only Bedrock actions that carry `bedrock:GuardrailIdentifier`. Converse and ConverseStream have no
 * IAM actions of their own: Bedrock authorizes them as these two.
 */
export const GUARDRAIL_ENFORCED_ACTIONS: readonly string[] = [
  'bedrock:InvokeModel',
  'bedrock:InvokeModelWithResponseStream',
];

/** Sid of the statement built by {@link buildGuardrailEnforcementStatement}. */
export const GUARDRAIL_ENFORCEMENT_SID = 'DenyModelCallsWithoutGuardrail';

/**
 * cdk-nag `AwsSolutions-IAM5` justification for the guardrail profile grant that
 * {@link buildGuardrailUseStatements} adds for a cross-Region guardrail.
 */
export const GUARDRAIL_PROFILE_WILDCARD_REASON =
  'The guardrail grant (AllowApplyBedrockGuardrail) wildcards the Region segment of the guardrail-profile ARN, ' +
  "because a cross-Region guardrail is applied in the profile's destination Regions, a list AWS sets per source " +
  'Region and changes over time; the account and the profile id are pinned (https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html, ' +
  'https://docs.aws.amazon.com/bedrock/latest/userguide/guardrail-profiles-permissions.html).';

/** Inputs to {@link buildGuardrailUseStatements}. */
export interface GuardrailUseStatementsProps {
  /** Unversioned guardrail ARN. */
  readonly guardrailArn: string;
  /** Key the guardrail is encrypted with. No KMS statement is built when omitted. */
  readonly kmsKeyArn?: string;
  /**
   * Guardrail profile id (for example `us.guardrail.v1:0`) of a guardrail that uses cross-Region
   * inference. Callers then need `bedrock:ApplyGuardrail` on the profile in every destination Region.
   */
  readonly crossRegionProfileId?: string;
}

/** Inputs to {@link buildGuardrailEnforcementStatement}. */
export interface GuardrailEnforcementStatementProps {
  /** Unversioned guardrail ARN. */
  readonly guardrailArn: string;
  /** `DRAFT` or a numbered version. Any value other than the literal `DRAFT` is treated as numbered. */
  readonly guardrailVersion: string;
}

/**
 * The value `bedrock:GuardrailIdentifier` carries for a model request naming this guardrail and version:
 * the bare guardrail ARN for `DRAFT`, `<guardrail ARN>:<version>` for a numbered version.
 */
export function guardrailIdentifierConditionValue(props: GuardrailEnforcementStatementProps): string {
  return props.guardrailVersion === GUARDRAIL_DRAFT_VERSION
    ? props.guardrailArn
    : `${props.guardrailArn}:${props.guardrailVersion}`;
}

/**
 * Grants a role what a model call through a guardrail needs: `bedrock:ApplyGuardrail` on the guardrail
 * (and on its guardrail profile in every Region, for a cross-Region guardrail), and `kms:Decrypt` on the
 * guardrail's CMK, which AWS documents as the inference requirement, plus read-only `kms:DescribeKey`.
 * The KMS grant is bounded by `kms:ViaService` to Bedrock in this Region, so the role can use the key only
 * when Bedrock calls KMS on its behalf, even where the key is shared with other data.
 *
 * @see https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions-kms.html
 * @see https://docs.aws.amazon.com/bedrock/latest/userguide/guardrail-profiles-permissions.html
 */
export function buildGuardrailUseStatements(scope: Construct, props: GuardrailUseStatementsProps): PolicyStatement[] {
  const profileId = props.crossRegionProfileId;
  if (profileId && !isUnresolvedAtSynth(profileId) && !GUARDRAIL_PROFILE_ID_PATTERN.test(profileId)) {
    throw new Error(
      `crossRegionProfileId must be a guardrail profile id such as us.guardrail.v1:0, got '${profileId}'.`,
    );
  }
  const { partition, region, account } = Stack.of(scope);
  // Destination Regions vary by source Region, so the profile is granted in every Region; the profile
  // id still confines the grant to that one system-defined profile.
  const profileArns = props.crossRegionProfileId
    ? [`arn:${partition}:bedrock:*:${account}:guardrail-profile/${props.crossRegionProfileId}`]
    : [];
  const applyStatement = new PolicyStatement({
    sid: 'AllowApplyBedrockGuardrail',
    effect: Effect.ALLOW,
    actions: ['bedrock:ApplyGuardrail'],
    resources: [props.guardrailArn, ...profileArns],
  });
  if (!props.kmsKeyArn) {
    return [applyStatement];
  }
  return [
    applyStatement,
    new PolicyStatement({
      sid: 'GuardrailKmsDecrypt',
      effect: Effect.ALLOW,
      actions: ['kms:Decrypt', 'kms:DescribeKey'],
      resources: [props.kmsKeyArn],
      conditions: {
        StringLike: {
          'kms:ViaService': `bedrock.${region}.amazonaws.com`,
        },
      },
    }),
  ];
}

/**
 * Denies the role's `InvokeModel` and `InvokeModelWithResponseStream` calls (Converse and ConverseStream
 * included) that do not name this guardrail and version, so the guardrail no longer depends on the caller
 * passing it. `StringNotEquals` is true when the key is absent, so a call naming no guardrail is denied
 * too. `Resource: *` keeps the Deny covering models a later grant adds. It cannot stop a caller excluding
 * parts of a prompt from evaluation with guardrail input tags.
 *
 * Fails closed: a value that does not match what the caller passes denies every model call. Do not put
 * it on a role that calls `RetrieveAndGenerate`, `InvokeAgent` or `InvokeInlineAgent`, whose internal
 * model calls do not all carry the guardrail.
 *
 * @see https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions-id.html
 */
export function buildGuardrailEnforcementStatement(props: GuardrailEnforcementStatementProps): PolicyStatement {
  return new PolicyStatement({
    sid: GUARDRAIL_ENFORCEMENT_SID,
    effect: Effect.DENY,
    actions: [...GUARDRAIL_ENFORCED_ACTIONS],
    resources: ['*'],
    conditions: {
      StringNotEquals: {
        'bedrock:GuardrailIdentifier': guardrailIdentifierConditionValue(props),
      },
    },
  });
}
