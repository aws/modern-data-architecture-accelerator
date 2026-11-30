/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaLambdaFunction } from '@aws-mdaa/lambda-constructs';
import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  MdaaTestApp,
} from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { QuickSightNamespaceL3Construct } from '../lib';

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('QuickSight namespace log-write grants with %s', (_label, namingFor) => {
  test('every grant matches its Lambda, past the 64-character name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    const federation = { url: 'test-url', providerArn: 'arn:test-partition:iam::test-account:role/test' };
    new QuickSightNamespaceL3Construct(testApp.testStack, 'teststack', {
      federations: [
        {
          ...federation,
          federationName: 'testFederation1',
          roles: { testReaders: { qsGroups: ['TestREADERS'], qsUserType: 'READER' } },
        },
        {
          ...federation,
          federationName: 'testFederation2',
          roles: { testAuthors: { qsGroups: ['TestAUTHORS'], qsUserType: 'AUTHOR' } },
        },
      ],
      roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
      naming,
    });
    const template = Template.fromStack(testApp.testStack).toJSON();

    // The namespace CR and each federation role's user-sync Lambda all write logs.
    const loggingFunctions = ['namespace-cr', 'user-testReaders', 'user-testAuthors'];
    for (const functionName of loggingFunctions) {
      const resolvedName = MdaaLambdaFunction.resolveFunctionName(naming, functionName);
      expect(JSON.stringify(template)).toContain(`"FunctionName":"${resolvedName}"`);
      expect(JSON.stringify(template)).toContain(`/aws/lambda/${resolvedName}*`);
    }
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});

describe('QuickSight namespace with no federation roles', () => {
  test('synthesizes, with no user-sync Lambda and no log-write grant for one', () => {
    const testApp = new MdaaTestApp();
    new QuickSightNamespaceL3Construct(testApp.testStack, 'teststack', {
      federations: [
        {
          federationName: 'testFederation',
          url: 'test-url',
          providerArn: 'arn:test-partition:iam::test-account:role/test',
          roles: {},
        },
      ],
      roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
      naming: testApp.naming,
    });
    // Synth fails if the user-sync role gets a log-write statement with no resources.
    const template = Template.fromStack(testApp.testStack).toJSON();

    const userFunctionPrefix = `${testApp.naming.resourceName()}-user-`;
    expect(JSON.stringify(template)).not.toContain(`/aws/lambda/${userFunctionPrefix}`);
    expect(JSON.stringify(template)).not.toContain(`"FunctionName":"${userFunctionPrefix}`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});

describe('QuickSight namespace with a role key repeated across federations', () => {
  test('fails on duplicate construct IDs, so the user-sync grant never sees a repeated key', () => {
    const testApp = new MdaaTestApp();
    const federation = {
      url: 'test-url',
      providerArn: 'arn:test-partition:iam::test-account:role/test',
      roles: { sharedKey: { qsGroups: ['TestREADERS'], qsUserType: 'READER' as const } },
    };
    expect(
      () =>
        new QuickSightNamespaceL3Construct(testApp.testStack, 'teststack', {
          federations: [
            { ...federation, federationName: 'testFederation1' },
            { ...federation, federationName: 'testFederation2' },
          ],
          roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
          naming: testApp.naming,
        }),
    ).toThrow("There is already a Construct with name 'user-sharedKey'");
  });
});
