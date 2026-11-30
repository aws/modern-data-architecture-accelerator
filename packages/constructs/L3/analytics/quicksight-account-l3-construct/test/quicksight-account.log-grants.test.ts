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
import { QuickSightAccountL3Construct } from '../lib';

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('QuickSight account log-write grants with %s', (_label, namingFor) => {
  test('every grant matches its Lambda, past the 64-character name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    new QuickSightAccountL3Construct(testApp.testStack, 'test-stack', {
      qsAccount: {
        edition: 'ENTERPRISE',
        authenticationMethod: 'IAM_AND_QUICKSIGHT',
        notificationEmail: 'test@example.com',
        vpcId: 'vpc-abcd1234',
        subnetIds: ['test-subnet-id1', 'test-subnet-id2'],
      },
      naming,
      roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
    });
    const template = Template.fromStack(testApp.testStack).toJSON();

    const accountCrFunctionName = MdaaLambdaFunction.resolveFunctionName(naming, 'qsAccount-cr-func');
    expect(JSON.stringify(template)).toContain(`"FunctionName":"${accountCrFunctionName}"`);
    expect(JSON.stringify(template)).toContain(`/aws/lambda/${accountCrFunctionName}*`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});
