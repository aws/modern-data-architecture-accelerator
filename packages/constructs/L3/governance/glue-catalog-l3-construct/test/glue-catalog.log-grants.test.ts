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
import { GlueCatalogL3Construct } from '../lib';

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('Glue catalog log-write grants with %s', (_label, namingFor) => {
  test('every grant matches its Lambda, past the 64-character name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    new GlueCatalogL3Construct(testApp.testStack, 'teststack', {
      roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
      naming,
      accessPolicies: {
        'test-access-policy': {
          resources: ['test-resource-1'],
          readPrincipalArns: ['arn:test-partition:iam::test-account:testread'],
        },
      },
      consumerAccounts: { id: 'test1' },
    });
    const template = Template.fromStack(testApp.testStack).toJSON();

    const catalogCrFunctionName = MdaaLambdaFunction.resolveFunctionName(naming, 'catalog-cr');
    expect(JSON.stringify(template)).toContain(`"FunctionName":"${catalogCrFunctionName}"`);
    expect(JSON.stringify(template)).toContain(`/aws/lambda/${catalogCrFunctionName}*`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});
