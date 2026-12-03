/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Annotations } from 'aws-cdk-lib';
import { IConstruct } from 'constructs';

/**
 * Environment variable the AgentCore service reads to choose where a Runtime or Harness delivers
 * its spans. `'true'` sends them to the agent's own log group (`/aws/bedrock-agentcore/runtimes/<id>-*`),
 * which carries the module's CMK, retention and PII masking. `'false'` sends them to the
 * account-shared `aws/spans` group, which carries none of those.
 *
 * Left unset, the service default varies by Region and resource creation date. This is a
 * service-read variable, not one of the ADOT `OTEL_*` variables.
 */
export const UNIFIED_TRACES_DESTINATION_ENV_VAR = 'UNIFIED_TRACES_DESTINATION_ENABLED';

/**
 * Returns the configured environment variables with {@link UNIFIED_TRACES_DESTINATION_ENV_VAR}
 * defaulted to `'true'`. The default is placed first so a configured value, including a `'false'`
 * opt-out, wins.
 */
export function buildAgentCoreEnvironmentVariables(configured?: { [key: string]: string }): { [key: string]: string } {
  return {
    [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'true',
    ...configured,
  };
}

/**
 * Whether spans go to the agent's own log group once {@link buildAgentCoreEnvironmentVariables}
 * has applied its default. Any value other than `'false'` counts as enabled, so a value whose meaning
 * to the service is unclear keeps the grant spans need; {@link warnOnSpanDestinationOptOut} flags it.
 * Derive the `logs:PutResourcePolicy` grant from this so it cannot disagree with the variable.
 */
export function spanDestinationEnabled(configured?: { [key: string]: string }): boolean {
  return buildAgentCoreEnvironmentVariables(configured)[UNIFIED_TRACES_DESTINATION_ENV_VAR] !== 'false';
}

/**
 * Warns at synth when {@link UNIFIED_TRACES_DESTINATION_ENV_VAR} is anything other than `'true'`:
 * an opt-out, or a value such as `'False'` or `'0'` whose meaning to the service is not documented.
 * Either way the spans may go to the account-shared `aws/spans` log group.
 * @param scope The Runtime or Harness construct the warning is attached to.
 * @param warningId The warning id, `@aws-mdaa/<module>:spanDestinationOptOut`.
 * @param configured The configured environment variables.
 */
export function warnOnSpanDestinationOptOut(
  scope: IConstruct,
  warningId: string,
  configured?: { [key: string]: string },
): void {
  const value = buildAgentCoreEnvironmentVariables(configured)[UNIFIED_TRACES_DESTINATION_ENV_VAR];
  if (value === 'true') {
    return;
  }
  Annotations.of(scope).addWarningV2(
    warningId,
    `environmentVariables.${UNIFIED_TRACES_DESTINATION_ENV_VAR} is '${value}', not 'true', so agent spans can go ` +
      `to the account-shared 'aws/spans' log group, which has no CMK encryption, retention or PII masking. ` +
      `Remove it, or set it to 'true', to keep spans in the agent's own log group.`,
  );
}
