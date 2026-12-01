/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaParamAndOutput } from '@aws-mdaa/construct'; //NOSONAR
import { MdaaResourceType } from '@aws-mdaa/naming';
import { CfnPolicyEngine, CfnPolicyEngineProps } from 'aws-cdk-lib/aws-bedrockagentcore';
import { Construct } from 'constructs';
import { MAX_POLICY_ENGINE_NAME_LENGTH, sanitizePolicyName, validatePolicyDescription } from './agentcore-policy-utils';

export { MAX_POLICY_ENGINE_NAME_LENGTH, sanitizePolicyName, validatePolicyDescription } from './agentcore-policy-utils';

/**
 * Properties for a compliant Bedrock AgentCore Policy Engine. The CMK is supplied as an ARN (the
 * caller resolves or creates it); this construct creates none of it, mirroring the Gateway L2's
 * key-consumer pattern (`MdaaAgentcoreGateway`).
 */
export interface MdaaAgentcorePolicyEngineProps extends MdaaConstructProps {
  /**
   * Logical policy engine name. MDAA-named and sanitized to the Policy Engine name pattern
   * (`^[A-Za-z][A-Za-z0-9_]*$`).
   */
  readonly policyEngineName: string;
  /**
   * ARN of the customer-managed KMS CMK used to encrypt the policy engine's data (policy
   * documents and evaluation state). Required; empty is rejected.
   */
  readonly kmsKeyArn: string;
  /**
   * Description of the policy engine. When set, must be 1-4096 characters.
   */
  readonly description?: string;
}

/**
 * Reusable CDK construct for a compliant Bedrock AgentCore Policy Engine. Wraps the L1
 * `CfnPolicyEngine`, enforcing MDAA's compliance invariants (customer-managed CMK always applied,
 * MDAA-named and sanitized to the Policy Engine name pattern). The CMK is not created here; the
 * caller supplies its ARN.
 */
export class MdaaAgentcorePolicyEngine extends CfnPolicyEngine {
  /** Builds the L1 props, applying the compliance overrides and validating inputs. */
  private static setProps(props: MdaaAgentcorePolicyEngineProps): CfnPolicyEngineProps {
    if (!props.kmsKeyArn) {
      // Compliance invariant: a policy engine is never left on an AWS-managed key. Its data
      // includes the organization's authorization logic and (via Policy evaluation) tool-call
      // arguments, so it gets the same always-on-CMK posture as the Gateway it may govern.
      throw new Error(
        'kmsKeyArn is required: the policy engine must always be encrypted with a customer-managed KMS CMK.',
      );
    }
    validatePolicyDescription(props.description);

    const name = sanitizePolicyName(
      props.naming
        .withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_POLICY_ENGINE)
        .resourceName(props.policyEngineName, MAX_POLICY_ENGINE_NAME_LENGTH),
      'Policy Engine',
    );

    return {
      name,
      description: props.description,
      encryptionKeyArn: props.kmsKeyArn,
    };
  }

  constructor(scope: Construct, id: string, props: MdaaAgentcorePolicyEngineProps) {
    super(scope, id, MdaaAgentcorePolicyEngine.setProps(props));

    // Publish the engine's own attributes (arn / id) so Policy resources and Gateway attachments
    // (bedrock-builder's `policyEngine.policyEngineArn`) can resolve it without hardcoding ARNs.
    const outputs: { name: string; value: string }[] = [
      { name: 'arn', value: this.attrPolicyEngineArn },
      { name: 'id', value: this.attrPolicyEngineId },
    ];

    outputs.forEach(output => {
      new MdaaParamAndOutput(this, {
        resourceType: 'policy-engine',
        resourceId: props.policyEngineName,
        name: output.name,
        value: output.value,
        ...props,
      });
    });
  }
}
