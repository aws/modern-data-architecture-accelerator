/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaParamAndOutput } from '@aws-mdaa/construct'; //NOSONAR
import { CfnPolicy, CfnPolicyProps } from 'aws-cdk-lib/aws-bedrockagentcore';
import { Construct } from 'constructs';
import { derivePolicyName } from './agentcore-cedar-policy-utils';
import {
  PolicyEnforcementMode,
  PolicyValidationMode,
  validatePolicyDescription,
  validatePolicyModes,
} from './agentcore-policy-utils';

// sanitizePolicyName/validatePolicyDescription are re-exported from agentcore-policy-engine.ts
// (shared with MdaaAgentcorePolicyEngine) - not re-exported here too, to avoid a duplicate-export
// collision in lib/index.ts's `export *` barrel.
export { MAX_POLICY_NAME_LENGTH, PolicyEnforcementMode, PolicyValidationMode } from './agentcore-policy-utils';

/**
 * Properties for a compliant Bedrock AgentCore Policy. The Cedar statement is supplied as a
 * string (the caller - the L3 orchestration construct - reads it from the config's `cedarFile` on
 * disk); this construct does no file I/O and does not generate or translate Cedar, only passes it
 * through. Authoring the statement itself is out of scope - see the module's
 * `sample_configs/policies/README.md` Cedar primer.
 */
export interface MdaaAgentcorePolicyProps extends MdaaConstructProps {
  /**
   * Logical policy name. MDAA-named and sanitized to the Policy name pattern
   * (`^[A-Za-z][A-Za-z0-9_]*$`).
   */
  readonly policyName: string;
  /**
   * Optional scope joined to `policyName` (`<nameScope>-<policyName>`) when deriving the AWS policy
   * name, so the same `policyName` under two scopes (for example two gateways) is named apart; AWS
   * requires a policy name to be unique within the account. Error messages and SSM paths still use
   * `policyName`. Omit for the unscoped name.
   */
  readonly nameScope?: string;
  /**
   * Identifier (`attrPolicyEngineId`) of the policy engine this policy belongs to.
   */
  readonly policyEngineId: string;
  /**
   * The Cedar policy statement, verbatim (read from the config's `cedarFile` by the caller).
   */
  readonly cedarStatement: string;
  /**
   * Enforcement mode. Required - no default (see {@link PolicyEnforcementMode}).
   */
  readonly enforcementMode: PolicyEnforcementMode;
  /**
   * Description of the policy. When set, must be 1-4096 characters.
   */
  readonly description?: string;
  /**
   * Validation mode. Optional for a `LOG_ONLY` policy; **required to be `FAIL_ON_ANY_FINDINGS`**
   * for an `ACTIVE` policy - an unset or `IGNORE_ALL_FINDINGS` validationMode on an ACTIVE policy
   * is rejected. Unset means AWS's `FAIL_ON_ANY_FINDINGS` (schema checks plus semantic analysis);
   * `IGNORE_ALL_FINDINGS` skips only the semantic analysis, the schema checks always run. MDAA
   * requires the value to be stated explicitly so it is visible in config.
   */
  readonly validationMode?: PolicyValidationMode;
}

/**
 * Reusable CDK construct for a compliant Bedrock AgentCore Policy (a Cedar statement registered
 * against a Policy Engine). Wraps the L1 `CfnPolicy`, enforcing MDAA's compliance invariants:
 * `enforcementMode` is required with no default (AWS's own CFN default is `ACTIVE`), an `ACTIVE`
 * policy must set `validationMode: FAIL_ON_ANY_FINDINGS` (no default or `IGNORE_ALL_FINDINGS`),
 * the Cedar statement is non-empty, and the name is MDAA-named and sanitized to the Policy name
 * pattern.
 */
export class MdaaAgentcorePolicy extends CfnPolicy {
  /** Builds the L1 props, applying the compliance overrides and validating inputs. */
  private static setProps(props: MdaaAgentcorePolicyProps): CfnPolicyProps {
    if (!props.policyEngineId) {
      throw new Error(
        `Policy "${props.policyName}" must specify the policyEngineId of the policy engine it belongs to.`,
      );
    }
    if (!props.cedarStatement || props.cedarStatement.trim().length === 0) {
      throw new Error(
        `Policy "${props.policyName}" must define a non-empty Cedar statement (cedarFile resolved to empty content).`,
      );
    }
    validatePolicyDescription(props.description, `Policy "${props.policyName}"`);
    validatePolicyModes(`Policy "${props.policyName}"`, props.enforcementMode, props.validationMode);

    const name = derivePolicyName(props.naming, props.policyName, props.nameScope);

    return {
      name,
      policyEngineId: props.policyEngineId,
      description: props.description,
      enforcementMode: props.enforcementMode,
      validationMode: props.validationMode,
      definition: {
        cedar: { statement: props.cedarStatement },
      },
    };
  }

  constructor(scope: Construct, id: string, props: MdaaAgentcorePolicyProps) {
    super(scope, id, MdaaAgentcorePolicy.setProps(props));

    const outputs: { name: string; value: string }[] = [
      { name: 'arn', value: this.attrPolicyArn },
      { name: 'id', value: this.attrPolicyId },
    ];

    outputs.forEach(output => {
      new MdaaParamAndOutput(this, {
        resourceType: 'policy',
        resourceId: props.policyName,
        name: output.name,
        value: output.value,
        ...props,
      });
    });
  }
}
