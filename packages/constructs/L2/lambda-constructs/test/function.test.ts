/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { IMdaaResourceNaming, MdaaResourceType } from '@aws-mdaa/naming';
import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  findUnmatchedLambdaLogGrants,
  MdaaResourceTypeAwareTestNaming,
  MdaaTestApp,
} from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';
import { IMdaaLambdaRole, MdaaLambdaFunction, MdaaLambdaRole } from '../lib';

const FUNCTION_NAME = 'test-function';
const INLINE_CODE = 'exports.handler = function(event, ctx, cb) { return cb(null, "hi"); }';
const HANDLER = 'index.handler';

/**
 * Adds the function under test to the test app's stack, created with `naming` and `FUNCTION_NAME`.
 * Without a `role`, it uses an imported role, which grants nothing.
 */
function addTestFunction(testApp: MdaaTestApp, naming: IMdaaResourceNaming, role?: IMdaaLambdaRole): void {
  new MdaaLambdaFunction(testApp.testStack, FUNCTION_NAME, {
    naming,
    functionName: FUNCTION_NAME,
    role:
      role ?? MdaaLambdaRole.fromRoleArn(testApp.testStack, 'role', 'arn:test-partition:iam::test-account:role/test'),
    runtime: Runtime.NODEJS_24_X,
    code: Code.fromInline(INLINE_CODE),
    handler: HANDLER,
  });
}

/** Synthesizes a function whose role grants log writes on `grantedName`, with a prefix past the name cap. */
function synthFunctionWithLogGrant(
  namingFor: (testApp: MdaaTestApp) => IMdaaResourceNaming,
  grantedName: (naming: IMdaaResourceNaming) => string,
): Record<string, unknown> {
  const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
  const naming = namingFor(testApp);
  const role = new MdaaLambdaRole(testApp.testStack, 'test-role', {
    naming,
    roleName: 'test-role',
    logGroupNames: [grantedName(naming)],
  });
  addTestFunction(testApp, naming, role);
  return Template.fromStack(testApp.testStack).toJSON();
}

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('MdaaLambdaFunction.resolveFunctionName with %s', (_label, namingFor) => {
  test('returns the FunctionName the function deploys with, truncated to at most 64 characters', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    addTestFunction(testApp, naming);

    const resolvedName = MdaaLambdaFunction.resolveFunctionName(naming, FUNCTION_NAME);
    expect(resolvedName.length).toBeLessThanOrEqual(64);
    expect(resolvedName).not.toBe(naming.resourceName(FUNCTION_NAME));
    Template.fromStack(testApp.testStack).hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: resolvedName,
    });
  });

  test('a log grant on the resolved name matches the function', () => {
    const template = synthFunctionWithLogGrant(namingFor, naming =>
      MdaaLambdaFunction.resolveFunctionName(naming, FUNCTION_NAME),
    );
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });

  test('a log grant on an uncapped name matches no function', () => {
    const template = synthFunctionWithLogGrant(namingFor, naming => naming.resourceName(FUNCTION_NAME));
    expect(findUnmatchedLambdaLogGrants(template)).toHaveLength(1);
  });
});

describe('MdaaLambdaFunction.resolveFunctionName below the 64-character cap', () => {
  test('returns the untruncated name the function deploys with', () => {
    const testApp = new MdaaTestApp();
    addTestFunction(testApp, testApp.naming);

    const resolvedName = MdaaLambdaFunction.resolveFunctionName(testApp.naming, FUNCTION_NAME);
    expect(resolvedName).toBe('test-org-test-env-test-domain-test-module-test-function');
    Template.fromStack(testApp.testStack).hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: resolvedName,
    });
  });
});

describe('MdaaLambdaFunction.resolveFunctionName with resource-type-aware naming', () => {
  test('a log grant on the same name typed as another resource matches no function', () => {
    // How MdaaCustomResource granted on its handler before: capped, but typed CUSTOM_RESOURCE.
    const template = synthFunctionWithLogGrant(
      testApp => new MdaaResourceTypeAwareTestNaming(testApp.naming),
      naming => naming.withResourceType(MdaaResourceType.CUSTOM_RESOURCE).resourceName(FUNCTION_NAME, 64),
    );
    expect(findUnmatchedLambdaLogGrants(template)).toHaveLength(1);
  });
});
