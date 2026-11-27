/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/** The mutable working version of a guardrail, as named in a model request. */
export const GUARDRAIL_DRAFT_VERSION = 'DRAFT';

/** A bare guardrail id, one of the two forms Bedrock accepts as a guardrail identifier. */
export const GUARDRAIL_ID_PATTERN = /^[a-z0-9]+$/;

/** An unversioned guardrail ARN, the other form Bedrock accepts as a guardrail identifier. */
export const GUARDRAIL_ARN_PATTERN = /^arn:aws[a-z-]*:bedrock:[a-z0-9-]+:\d{12}:guardrail\/[a-z0-9]+$/;

/** A numbered guardrail version. */
export const GUARDRAIL_NUMBERED_VERSION_PATTERN = /^[1-9]\d{0,7}$/;

/** `DRAFT` or a numbered guardrail version: the versions a model request can name. */
export const GUARDRAIL_VERSION_PATTERN = /^(DRAFT|[1-9]\d{0,7})$/;

/** A system-defined guardrail profile id, such as `us.guardrail.v1:0`. */
export const GUARDRAIL_PROFILE_ID_PATTERN = /^[a-z-]+\.guardrail\.v\d+:\d+$/;
