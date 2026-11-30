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
import { M2MApiL3Construct } from '../lib';

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('M2M API log-write grants with %s', (_label, namingFor) => {
  test('every grant matches its Lambda, past the 64-character name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    new M2MApiL3Construct(testApp.testStack, 'teststack', {
      naming,
      roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
      m2mApiProps: {
        adminRoles: [{ id: 'test-role-id' }],
        targetBucketName: 'test-bkt-name',
        targetPrefix: 'testing',
        allowedCidrs: ['10.0.0.0/8'],
        concurrencyLimit: 10,
      },
    });
    const template = Template.fromStack(testApp.testStack).toJSON();

    for (const functionName of ['log-auth-event', 'signed-s3-url-gen']) {
      const resolvedName = MdaaLambdaFunction.resolveFunctionName(naming, functionName);
      expect(JSON.stringify(template)).toContain(`"FunctionName":"${resolvedName}"`);
      expect(JSON.stringify(template)).toContain(`/aws/lambda/${resolvedName}*`);
    }
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});
