/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAppConfigParser, MdaaAppConfigParserProps, MdaaBaseConfigContents } from '@aws-mdaa/app';
import {
  BedrockAgentcorePolicyProps,
  GatewayReferenceProperty,
  PoliciesMap,
  PolicyEngineProperty,
} from '@aws-mdaa/bedrock-agentcore-policy-l3-construct';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { Stack } from 'aws-cdk-lib';
import * as configSchema from './config-schema.json';

/**
 * Configuration for the Bedrock AgentCore Policy application. Picked directly from
 * {@link BedrockAgentcorePolicyProps} on the L3 construct (one source of truth, including its
 * full JSDoc), so a new L3 field this app should expose is a compile error, not a silently-missing
 * one, and so the generated config schema/SCHEMA.md carry the L3's own documentation verbatim.
 */
export interface BedrockAgentcorePolicyConfigContents
  extends
    MdaaBaseConfigContents,
    Pick<
      BedrockAgentcorePolicyProps,
      'policyEngine' | 'policies' | 'dataAdminRoles' | 'kmsKeyArn' | 'gatewayReference'
    > {}

/**
 * Configuration parser for the Bedrock AgentCore Policy application. Validates and parses YAML
 * configuration files against the generated JSON schema, then exposes the parsed fields for
 * {@link BedrockAgentcorePolicyApp} to pass to the L3 construct.
 */
export class BedrockAgentcorePolicyConfigParser extends MdaaAppConfigParser<BedrockAgentcorePolicyConfigContents> {
  /** The policy engine this module provisions. */
  public readonly policyEngine: PolicyEngineProperty;
  /** Cedar policies to register against the engine, keyed by a logical policy name. */
  public readonly policies?: PoliciesMap;
  /** Admin roles granted key-admin access to the module-created KMS key. */
  public readonly dataAdminRoles: MdaaRoleRef[];
  /** Existing customer-managed KMS key ARN (omit to have the module create one). */
  public readonly kmsKeyArn?: string;
  /** Identifies the gateway this engine's policies are written against, for Cedar token substitution. */
  public readonly gatewayReference?: GatewayReferenceProperty;

  constructor(stack: Stack, props: MdaaAppConfigParserProps) {
    super(stack, props, configSchema);

    this.policyEngine = this.configContents.policyEngine;
    this.policies = this.configContents.policies;
    this.dataAdminRoles = this.configContents.dataAdminRoles;
    this.kmsKeyArn = this.configContents.kmsKeyArn;
    this.gatewayReference = this.configContents.gatewayReference;
  }
}
