/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  MdaaTestApp,
} from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';
import { MdaaCustomResource } from '../lib';

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('MdaaCustomResource handler log grant with %s', (_label, namingFor) => {
  test('grants on the handler function name, past the 64-character cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    new MdaaCustomResource(testApp.testStack, 'test-construct', {
      naming,
      resourceType: 'testing',
      code: Code.fromAsset('./test/src/lambda/test'),
      runtime: Runtime.PYTHON_3_14,
      handler: 'test.lambda_handler',
      handlerProps: { testProp: 'testValue' },
    });
    const template = Template.fromStack(testApp.testStack);

    const handlerFunctionName = MdaaCustomResource.handlerFunctionName(naming, 'testing');
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: handlerFunctionName,
      Handler: 'test.lambda_handler',
    });
    expect(JSON.stringify(template.toJSON())).toContain(`/aws/lambda/${handlerFunctionName}*`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template.toJSON())).not.toThrow();
  });
});
