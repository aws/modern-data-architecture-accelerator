/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  GUARDRAIL_ARN_PATTERN,
  GUARDRAIL_DRAFT_VERSION,
  GUARDRAIL_NUMBERED_VERSION_PATTERN,
} from '@aws-mdaa/ai-helper';
import { isUnresolvedAtSynth } from '@aws-mdaa/construct';
import { CfnEnforcedGuardrailConfiguration } from 'aws-cdk-lib/aws-bedrock';
import { Construct } from 'constructs';

/**
 * Whether the enforced guardrail honors the guardrail input tags a caller puts in its request.
 *
 * AWS: `SelectiveContentGuarding.System` and `SelectiveContentGuarding.Messages` of
 * `AWS::Bedrock::EnforcedGuardrailConfiguration`
 */
export enum EnforcedGuardrailContentGuarding {
  /**
   * Evaluate only the content inside the caller's guard content tags. With no tags, a system prompt is
   * not evaluated and messages are evaluated in full.
   */
  SELECTIVE = 'SELECTIVE',
  /** Evaluate all content, whatever the caller tags. */
  COMPREHENSIVE = 'COMPREHENSIVE',
}

/**
 * Which parts of a request the enforced guardrail evaluates. Under `SELECTIVE`, a caller that tags only
 * part of its prompt keeps the rest out of evaluation; `COMPREHENSIVE` closes that bypass.
 *
 * Use cases: Evaluating every prompt in full whatever callers tag; Letting trusted callers that tag
 * user-generated content limit evaluation to it
 *
 * AWS: `SelectiveContentGuarding` of `AWS::Bedrock::EnforcedGuardrailConfiguration`
 *
 * Validation: Optional; each field SELECTIVE or COMPREHENSIVE
 */
export interface EnforcedGuardrailContentGuardingProps {
  /**
   * How the enforced guardrail evaluates system prompts. `SELECTIVE` evaluates only tagged content,
   * and nothing in a system prompt that has no tags.
   *
   * Use cases: Evaluating every system prompt in full; Skipping system prompts that callers control
   *
   * AWS: `SelectiveContentGuarding.System`
   *
   * Validation: Optional; SELECTIVE or COMPREHENSIVE
   * @default "COMPREHENSIVE"
   **/
  readonly system?: EnforcedGuardrailContentGuarding;
  /**
   * How the enforced guardrail evaluates user and assistant messages. `SELECTIVE` evaluates only tagged
   * content, and all of a message that has no tags.
   *
   * Use cases: Evaluating every message in full; Limiting evaluation to tagged user-generated content
   *
   * AWS: `SelectiveContentGuarding.Messages`
   *
   * Validation: Optional; SELECTIVE or COMPREHENSIVE
   * @default "COMPREHENSIVE"
   **/
  readonly messages?: EnforcedGuardrailContentGuarding;
}

/**
 * A Bedrock Guardrail version applied to every Bedrock model invocation in this account and Region,
 * including calls that name no guardrail. It adds to any guardrails a request names rather than
 * replacing them: Bedrock applies both, and the most restrictive control wins. It is a setting of the
 * whole account and Region, so it applies to every caller there, not only to MDAA-deployed workloads.
 *
 * Use cases: A baseline guardrail no Bedrock caller in the account can leave out; Organization-wide
 * content policy applied below per-application guardrails
 *
 * AWS: `AWS::Bedrock::EnforcedGuardrailConfiguration` (account-level guardrail enforcement)
 *
 * Validation: guardrailArn and version are required; version must be a number, not DRAFT
 */
export interface EnforcedGuardrailProps {
  /**
   * Unversioned ARN of the guardrail to enforce, for example the `guardrail/<name>/arn` SSM parameter a
   * bedrock-builder module publishes. Reference a bedrock-builder guardrail from an earlier domain:
   * that module deploys after this one within a domain.
   *
   * Use cases: Guardrail from a bedrock-builder module in an earlier domain; Externally created guardrail
   *
   * AWS: `GuardrailIdentifier` of `AWS::Bedrock::EnforcedGuardrailConfiguration`
   *
   * Validation: Required; String; arn:<partition>:bedrock:<region>:<account>:guardrail/<id>, with no version suffix
   **/
  readonly guardrailArn: string;
  /**
   * Numbered guardrail version to enforce, for example the `guardrail/<name>/version` SSM parameter a
   * bedrock-builder guardrail with `versionPublishing` publishes. Account-level enforcement does not
   * accept `DRAFT`. The version is read when CloudFormation updates this module's stack, so a version the
   * guardrail publishes later is not enforced until this module deploys again.
   *
   * Use cases: Pinning the account to a reviewed guardrail configuration
   *
   * AWS: `GuardrailVersion` of `AWS::Bedrock::EnforcedGuardrailConfiguration`
   *
   * Validation: Required; String; a version number 1-99999999, not DRAFT
   **/
  readonly version: string;
  /**
   * Which parts of a request the guardrail evaluates. Both default to `COMPREHENSIVE`, so guardrail input
   * tags cannot keep content out of evaluation.
   *
   * Use cases: Honoring input tags from callers trusted to tag the right content
   *
   * AWS: `SelectiveContentGuarding` of `AWS::Bedrock::EnforcedGuardrailConfiguration`
   *
   * Validation: Optional; EnforcedGuardrailContentGuardingProps
   **/
  readonly selectiveContentGuarding?: EnforcedGuardrailContentGuardingProps;
  /**
   * Foundation model IDs the guardrail is not enforced on, for every caller in the account and Region.
   * List the embedding model of every knowledge base there: Bedrock cannot apply a guardrail to an
   * embedding model, so while it is enforced, knowledge bases on that model fail to ingest. An embedding
   * model returns vectors, not text, so exempting it leaves every text-generating call enforced.
   * A knowledge base that parses documents with a foundation model (`parsingStrategy:
   * BEDROCK_FOUNDATION_MODEL`) may also fail to ingest; if it does, list the parsing model too, which lets
   * any caller in the account and Region call that model without the enforced guardrail. Omit to enforce
   * on every model.
   *
   * Use cases: Exempting knowledge base embedding models; Exempting a knowledge base's document parsing model
   *
   * AWS: `ModelEnforcement.ExcludedModels`, with `IncludedModels: [ALL]`
   *
   * Validation: Optional; String[]; unique foundation model IDs such as amazon.titan-embed-text-v2:0
   * @minItems 1
   * @uniqueItems true
   **/
  readonly excludedModels?: string[];
}

// The model identifier pattern of the Bedrock ModelEnforcement API shape.
const MODEL_ID_PATTERN = /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}(:[a-z0-9-]{1,63}){0,2}(\/[a-z0-9]{12})?$/;
// Enforced on every model, apart from the exclusions.
const ALL_MODELS = 'ALL';

function validateGuardrailVersion(version: string): void {
  if (isUnresolvedAtSynth(version)) {
    return;
  }
  if (version.toUpperCase() === GUARDRAIL_DRAFT_VERSION) {
    throw new Error(
      'enforcedGuardrail.version must be a numbered guardrail version: account-level enforcement does not ' +
        'accept DRAFT. Set versionPublishing on the guardrail and reference its guardrail/<name>/version parameter.',
    );
  }
  if (!GUARDRAIL_NUMBERED_VERSION_PATTERN.test(version)) {
    throw new Error(`enforcedGuardrail.version must be a version number 1-99999999, got '${version}'.`);
  }
}

function validateExcludedModels(excludedModels: string[]): void {
  const invalid = excludedModels.filter(model => !isUnresolvedAtSynth(model) && !MODEL_ID_PATTERN.test(model));
  if (invalid.length > 0) {
    const quotedInvalid = invalid.map(model => `'${model}'`).join(', ');
    throw new Error(
      `enforcedGuardrail.excludedModels entries must be foundation model IDs such as ` +
        `amazon.titan-embed-text-v2:0, got ${quotedInvalid}.`,
    );
  }
  if (new Set(excludedModels).size !== excludedModels.length) {
    throw new Error('enforcedGuardrail.excludedModels lists a model more than once.');
  }
}

/**
 * Rejects an enforced guardrail configuration that CloudFormation would refuse at deploy: a versioned or
 * malformed ARN, `DRAFT` or another value that is not a version number, or a malformed excluded model.
 * Values unknown at synth, such as SSM references, are left to the deploy.
 */
export function validateEnforcedGuardrail(guardrail: EnforcedGuardrailProps): void {
  const { guardrailArn } = guardrail;
  if (!isUnresolvedAtSynth(guardrailArn) && !GUARDRAIL_ARN_PATTERN.test(guardrailArn)) {
    throw new Error(
      `enforcedGuardrail.guardrailArn must be an unversioned guardrail ARN ` +
        `(arn:<partition>:bedrock:<region>:<account>:guardrail/<id>), got '${guardrailArn}'. ` +
        'Set the version in enforcedGuardrail.version.',
    );
  }
  validateGuardrailVersion(guardrail.version);
  validateExcludedModels(guardrail.excludedModels ?? []);
}

/**
 * Creates the account-level enforced guardrail configuration. Content guarding is rendered explicitly,
 * `COMPREHENSIVE` unless configured, so the template states what is evaluated. Model enforcement is
 * rendered only for exclusions, which leaves every model enforced otherwise.
 */
export function createEnforcedGuardrailConfiguration(
  scope: Construct,
  guardrail: EnforcedGuardrailProps,
): CfnEnforcedGuardrailConfiguration {
  const excludedModels = guardrail.excludedModels ?? [];
  return new CfnEnforcedGuardrailConfiguration(scope, 'enforced-guardrail', {
    guardrailIdentifier: guardrail.guardrailArn,
    guardrailVersion: guardrail.version,
    selectiveContentGuarding: {
      system: guardrail.selectiveContentGuarding?.system ?? EnforcedGuardrailContentGuarding.COMPREHENSIVE,
      messages: guardrail.selectiveContentGuarding?.messages ?? EnforcedGuardrailContentGuarding.COMPREHENSIVE,
    },
    modelEnforcement:
      excludedModels.length > 0 ? { includedModels: [ALL_MODELS], excludedModels: [...excludedModels] } : undefined,
  });
}
