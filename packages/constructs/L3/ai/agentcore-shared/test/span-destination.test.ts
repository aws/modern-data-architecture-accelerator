/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { App, Stack } from 'aws-cdk-lib';
import { Annotations, Match } from 'aws-cdk-lib/assertions';
import {
  buildAgentCoreEnvironmentVariables,
  spanDestinationEnabled,
  UNIFIED_TRACES_DESTINATION_ENV_VAR,
  warnOnSpanDestinationOptOut,
} from '../lib/span-destination';

describe('buildAgentCoreEnvironmentVariables', () => {
  test('defaults the span destination to the agent log group when nothing is configured', () => {
    expect(buildAgentCoreEnvironmentVariables()).toEqual({ [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'true' });
  });

  test('keeps configured variables alongside the default', () => {
    expect(buildAgentCoreEnvironmentVariables({ LOG_LEVEL: 'DEBUG' })).toEqual({
      [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'true',
      LOG_LEVEL: 'DEBUG',
    });
  });

  test('lets a configured opt-out override the default', () => {
    expect(buildAgentCoreEnvironmentVariables({ [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'false' })).toEqual({
      [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'false',
    });
  });
});

describe('spanDestinationEnabled', () => {
  test('is enabled by default', () => {
    expect(spanDestinationEnabled()).toBe(true);
    expect(spanDestinationEnabled({ LOG_LEVEL: 'DEBUG' })).toBe(true);
  });

  test.each(['true', 'TRUE', 'False', ''])('treats %p as enabled', value => {
    expect(spanDestinationEnabled({ [UNIFIED_TRACES_DESTINATION_ENV_VAR]: value })).toBe(true);
  });

  test("is disabled only by an explicit 'false'", () => {
    expect(spanDestinationEnabled({ [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'false' })).toBe(false);
  });
});

describe('warnOnSpanDestinationOptOut', () => {
  const WARNING_ID = '@aws-mdaa/test:spanDestinationOptOut';
  const warningsFor = (configured?: { [key: string]: string }) => {
    const stack = new Stack(new App(), 'TestStack');
    warnOnSpanDestinationOptOut(stack, WARNING_ID, configured);
    return Annotations.fromStack(stack).findWarning('*', Match.stringLikeRegexp('aws/spans'));
  };

  test('does not warn by default or for an explicit true', () => {
    expect(warningsFor()).toHaveLength(0);
    expect(warningsFor({ LOG_LEVEL: 'DEBUG' })).toHaveLength(0);
    expect(warningsFor({ [UNIFIED_TRACES_DESTINATION_ENV_VAR]: 'true' })).toHaveLength(0);
  });

  test.each(['false', 'False', 'FALSE', 'TRUE', '0', ''])('warns for %p and names the value', value => {
    const warnings = warningsFor({ [UNIFIED_TRACES_DESTINATION_ENV_VAR]: value });

    expect(warnings).toHaveLength(1);
    expect(JSON.stringify(warnings[0].entry.data)).toContain(`is '${value}', not 'true'`);
    expect(JSON.stringify(warnings[0].entry.data)).toContain(WARNING_ID);
  });
});
