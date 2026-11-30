/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaCustomResource } from '@aws-mdaa/custom-constructs';
import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  MdaaTestApp,
} from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { Role } from 'aws-cdk-lib/aws-iam';
import { MdaaDatazoneFormType } from '../lib';

// grantHandlerLogs is shared by the form-type, glossary and glossary-term-relations constructs;
// the form type exercises it end to end with a caller-supplied handler role.
describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('grantHandlerLogs with %s', (_label, namingFor) => {
  test("grants the shared handler role logs on the handler function's log group, past the 64-character cap", () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    new MdaaDatazoneFormType(testApp.testStack, 'test-form', {
      naming,
      domainIdentifier: 'dzd_testdomain',
      owningProjectIdentifier: 'prjtest123',
      formName: 'CustomerForm',
      fields: { name: { type: 'String' } },
      handlerRole: Role.fromRoleArn(testApp.testStack, 'cr-role', 'arn:test-partition:iam::test-account:role/cr-role'),
    });

    const template = Template.fromStack(testApp.testStack).toJSON();

    const handlerFunctionName = MdaaCustomResource.handlerFunctionName(naming, 'DataZoneFormType');
    expect(JSON.stringify(template)).toContain(`/aws/lambda/${handlerFunctionName}*`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});
