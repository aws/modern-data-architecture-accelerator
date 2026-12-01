/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaNagSuppressions } from '@aws-mdaa/construct';
import { MdaaRole } from '@aws-mdaa/iam-constructs';
import { Stack } from 'aws-cdk-lib';
import { RuleTargetInput } from 'aws-cdk-lib/aws-events';
import { SnsTopic } from 'aws-cdk-lib/aws-events-targets';
import { ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { ITopic } from 'aws-cdk-lib/aws-sns';
import { MdaaRule } from './rule';

/** Inputs for {@link addSnsNotificationTarget}. */
export interface SnsNotificationTargetProps extends MdaaConstructProps {
  /** The topic to publish the rule's matches to. */
  readonly topic: ITopic;
  /** The notification body, usually an input transformer. */
  readonly message: RuleTargetInput;
  /** Short, stable name for the delivery role; MDAA naming prefixes and truncates it. */
  readonly roleName: string;
}

/**
 * Adds an SNS topic as a rule target, delivered through a role that only this rule can use. Shared so every
 * MDAA rule notifying a topic gets the same grant, trust and suppressions.
 *
 * The delivery role is granted publish, and CMK use, scoped to this topic, instead of an unconditioned
 * service-principal grant on the topic and key policies that would authorize every rule in the account. A
 * KMS resource policy cannot carry aws:SourceArn for this path, so an identity policy is the only scoped
 * option, and it also works for an imported topic, whose resource policy CDK cannot change. The role trusts
 * `events.amazonaws.com` only for this rule in this account, per EventBridge's confused-deputy guidance.
 * https://docs.aws.amazon.com/sns/latest/dg/sns-key-management.html#compatibility-with-aws-services
 * https://docs.aws.amazon.com/eventbridge/latest/userguide/cross-service-confused-deputy-prevention.html
 *
 * @param rule - The rule whose matches are published
 * @param props - Topic, message and the delivery role's name
 * @returns The delivery role
 */
export function addSnsNotificationTarget(rule: MdaaRule, props: SnsNotificationTargetProps): MdaaRole {
  const role = new MdaaRole(rule, 'NotificationRole', {
    naming: props.naming,
    createParams: props.createParams,
    createOutputs: props.createOutputs,
    roleName: props.roleName,
    assumedBy: new ServicePrincipal('events.amazonaws.com', {
      conditions: {
        StringEquals: { 'aws:SourceAccount': Stack.of(rule).account, 'aws:SourceArn': rule.ruleArnForTrustPolicy },
      },
    }),
    description: 'Publishes the matches of one EventBridge rule to its notification topic',
  });
  rule.addTarget(new SnsTopic(props.topic, { message: props.message, role }));

  // CDK grants publish (and key use) as the role's inline default policy, which NIST/PCI/HIPAA flag.
  const inlinePolicyReason =
    "CDK's SNS target grants this role publish on one notification topic, and use of that topic's key, as an " +
    "inline policy. The role exists only to publish one rule's matches, so a managed policy would be no more " +
    'scoped. Matches the EventBridge target-role suppression in @aws-mdaa/dataops-stepfunction-l3-construct.';
  MdaaNagSuppressions.addCodeResourceSuppressions(
    role,
    [
      { id: 'NIST.800.53.R5-IAMNoInlinePolicy', reason: inlinePolicyReason },
      { id: 'HIPAA.Security-IAMNoInlinePolicy', reason: inlinePolicyReason },
      { id: 'PCI.DSS.321-IAMNoInlinePolicy', reason: inlinePolicyReason },
      {
        id: 'AwsSolutions-IAM5',
        reason:
          'kms:GenerateDataKey* is an action family required for SNS envelope encryption, not a resource ' +
          'wildcard - the trailing * is part of the action name and resources stay scoped to this topic ' +
          'and its key. See https://docs.aws.amazon.com/service-authorization/latest/reference/list_awskeymanagementservice.html',
        appliesTo: ['Action::kms:GenerateDataKey*'],
      },
    ],
    true,
  );
  return role;
}
