/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaParamAndOutput } from '@aws-mdaa/construct'; //NOSONAR
import { MdaaResourceType } from '@aws-mdaa/naming';
import { RemovalPolicy } from 'aws-cdk-lib';
import { CfnMemory, CfnMemoryProps } from 'aws-cdk-lib/aws-bedrockagentcore';
import { Construct } from 'constructs';
import {
  buildIndexedKeys,
  buildMemoryStrategy,
  MAX_MEMORY_NAME_LENGTH,
  NamedMemoryStrategyProps,
  recordExpiryPropertyOverrides,
  sanitizeMemoryName,
  validateEventExpiryDays,
  validateMemoryDescription,
  validateMemoryStrategies,
} from './agentcore-memory-utils';

export * from './agentcore-memory-utils';

/**
 * Properties for a compliant Bedrock AgentCore Memory. The KMS key is supplied as an ARN; this
 * construct does not create it.
 */
export interface MdaaAgentcoreMemoryProps extends MdaaConstructProps {
  /** Logical memory name. MDAA-named and sanitized to the memory name pattern. */
  readonly memoryName: string;
  /** ARN of the customer-managed KMS key that encrypts the memory. Required; empty is rejected. */
  readonly kmsKeyArn: string;
  /** Days short-term events are kept (3-3650). Required. */
  readonly eventExpiryDays: number;
  /** Description of the memory (1-4096 characters). */
  readonly description?: string;
  /** Long-term strategies, keyed by strategy name. Each needs an explicit namespace and record expiry. */
  readonly strategies?: NamedMemoryStrategyProps;
}

/**
 * Derives the deployed memory `Name` from the logical name: MDAA-named, capped at 48 characters, and
 * sanitized to `^[a-zA-Z][a-zA-Z0-9_]{0,47}$`.
 */
function deriveMemoryName(naming: MdaaConstructProps['naming'], memoryName: string): string {
  return sanitizeMemoryName(
    naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_MEMORY).resourceName(memoryName, MAX_MEMORY_NAME_LENGTH),
  );
}

/**
 * Reusable CDK construct for a compliant Bedrock AgentCore Memory. Wraps the L1 `CfnMemory`,
 * enforcing MDAA's compliance invariants: a customer-managed KMS key, an explicit event expiry, and
 * for every long-term strategy an explicit namespace and an explicit record expiry (where keeping
 * records forever has to be written out as `never`). The memory is retained on stack deletion and
 * replacement, because it holds the only copy of what it stores.
 */
export class MdaaAgentcoreMemory extends CfnMemory {
  /** Builds the L1 props, applying the compliance overrides and validating inputs. */
  private static setProps(props: MdaaAgentcoreMemoryProps): CfnMemoryProps {
    if (!props.kmsKeyArn) {
      // Compliance invariant: a memory is never left on an AWS-owned key.
      throw new Error('kmsKeyArn is required: the memory must always be encrypted with a customer-managed KMS key.');
    }
    validateEventExpiryDays(props.memoryName, props.eventExpiryDays);
    validateMemoryDescription(props.description, `Memory "${props.memoryName}"`);
    const strategies = props.strategies ?? {};
    validateMemoryStrategies(props.memoryName, strategies);

    const memoryStrategies = Object.entries(strategies).map(([strategyName, strategy]) =>
      buildMemoryStrategy(strategyName, strategy),
    );

    return {
      name: deriveMemoryName(props.naming, props.memoryName),
      description: props.description,
      encryptionKeyArn: props.kmsKeyArn,
      eventExpiryDuration: props.eventExpiryDays,
      memoryStrategies: memoryStrategies.length > 0 ? memoryStrategies : undefined,
      indexedKeys: buildIndexedKeys(props.memoryName, strategies),
    };
  }

  constructor(scope: Construct, id: string, props: MdaaAgentcoreMemoryProps) {
    super(scope, id, MdaaAgentcoreMemory.setProps(props));

    Object.entries(recordExpiryPropertyOverrides(props.strategies ?? {})).forEach(([path, days]) =>
      this.addPropertyOverride(path, days),
    );

    // DeletionPolicy and UpdateReplacePolicy Retain: removing the memory from config never deletes its
    // records, and a change that would replace it under the same name fails instead of losing them.
    this.applyRemovalPolicy(RemovalPolicy.RETAIN);

    const outputs: { name: string; value: string }[] = [
      { name: 'arn', value: this.attrMemoryArn },
      { name: 'id', value: this.attrMemoryId },
    ];
    outputs.forEach(output => {
      new MdaaParamAndOutput(this, {
        resourceType: 'memory',
        resourceId: props.memoryName,
        name: output.name,
        value: output.value,
        ...props,
      });
    });
  }
}
