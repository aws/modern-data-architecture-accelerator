/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaParamAndOutput } from '@aws-mdaa/construct'; //NOSONAR
import { MdaaResourceType } from '@aws-mdaa/naming';
import { Stack } from 'aws-cdk-lib';
import { EventPattern, IRule, Rule, RuleProps } from 'aws-cdk-lib/aws-events';
import { Construct } from 'constructs';

/** Maximum length of an EventBridge rule name. */
const MAX_RULE_NAME_LENGTH = 64;

/** Name of the account's default event bus, which rule ARNs leave out. */
const DEFAULT_EVENT_BUS_NAME = 'default';

export interface MdaaRuleProps extends MdaaConstructProps {
  /**
   * Short, stable name for the rule. The MDAA naming convention prefixes this with
   * `<org>-<env>-<domain>-<module>-` and truncates to the 64-character rule-name limit,
   * so pass the unprefixed name only.
   *
   * Note that with a typical prefix the entire suffix may be replaced by the
   * uniqueness hash, in which case this name does not appear in the deployed name at
   * all. Names stay unique and stable either way (the hash covers the full
   * pre-truncation name), but operators should identify a rule by its description
   * rather than by its name.
   */
  readonly ruleName: string;
  /** Human-readable description of what the rule matches. */
  readonly description?: string;
  /** The event pattern the rule matches. Required unless `schedule` is supplied. */
  readonly eventPattern?: EventPattern;
  /** Schedule expression, for a scheduled rather than event-pattern-driven rule. */
  readonly schedule?: RuleProps['schedule'];
  /** Whether the rule is enabled. @default true */
  readonly enabled?: boolean;
  /** The event bus to associate the rule with. @default the account's default bus */
  readonly eventBus?: RuleProps['eventBus'];
  /**
   * Targets invoked when the rule matches. Targets may also be added after
   * construction via `addTarget`.
   */
  readonly targets?: RuleProps['targets'];
}

/**
 * Interface for IMdaaRule.
 */
export type IMdaaRule = IRule;

/**
 * Construct for a compliant EventBridge Rule.
 *
 * Applies the MDAA naming convention to the rule name and publishes the rule's name
 * and ARN to SSM Parameter Store / CloudFormation outputs for cross-module reference,
 * matching the convention of the other MDAA L2 constructs.
 *
 * Note there is no encryption or logging surface to enforce on a rule itself: an
 * EventBridge rule holds no data at rest. Compliance for what a rule *targets* (an
 * encrypted SNS topic, a Lambda function) lives with those resources.
 */
export class MdaaRule extends Rule implements IMdaaRule {
  private static setProps(props: MdaaRuleProps): RuleProps {
    const ruleNaming = props.naming.withResourceType(MdaaResourceType.EVENTBRIDGE_RULE);
    const overrideProps = {
      ruleName: ruleNaming.resourceName(props.ruleName, MAX_RULE_NAME_LENGTH),
    };
    return { ...props, ...overrideProps };
  }

  /**
   * The rule's ARN, built from its name rather than read from the deployed rule. Use it where the rule
   * references the resource in turn, such as a target role's trust policy condition, which `ruleArn` would
   * make a dependency cycle.
   */
  public readonly ruleArnForTrustPolicy: string;

  constructor(scope: Construct, id: string, props: MdaaRuleProps) {
    super(scope, id, MdaaRule.setProps(props));

    // Rules on a custom bus have the bus name in their ARN; the default bus's rules do not, even when the
    // default bus is passed in explicitly. An unresolved bus name is taken to be a custom bus.
    const busName = props.eventBus?.eventBusRef.eventBusName;
    const onCustomBus = busName !== undefined && busName !== DEFAULT_EVENT_BUS_NAME;
    const resourceName = onCustomBus ? `${busName}/${this.physicalName}` : this.physicalName;
    this.ruleArnForTrustPolicy = Stack.of(this).formatArn({ service: 'events', resource: 'rule', resourceName });

    new MdaaParamAndOutput(
      this,
      {
        resourceType: 'eventbridge-rule',
        resourceId: props.ruleName,
        name: 'name',
        value: this.ruleName,
        ...props,
      },
      scope,
    );

    new MdaaParamAndOutput(
      this,
      {
        resourceType: 'eventbridge-rule',
        resourceId: props.ruleName,
        name: 'arn',
        value: this.ruleArn,
        ...props,
      },
      scope,
    );
  }
}
