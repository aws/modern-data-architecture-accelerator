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
import { QuickSightProjectL3Construct, SharedFoldersPermissionsProps } from '../lib';

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('QuickSight project log-write grants with %s', (_label, namingFor) => {
  test('every grant matches its Lambda, past the 64-character name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    const naming = namingFor(testApp);
    const readers: SharedFoldersPermissionsProps = { principal: 'READERS_GROUP', actions: 'READER_FOLDER' };
    new QuickSightProjectL3Construct(testApp.testStack, 'test-stack', {
      principals: {
        READERS_GROUP: 'arn:test-partition:quicksight:test-region:test-account:group/testNamespace/testReaders',
      },
      sharedFolders: { testReadFolder: { permissions: [readers] } },
      naming,
      roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
    });
    const template = Template.fromStack(testApp.testStack).toJSON();

    const foldersCrFunctionName = MdaaLambdaFunction.resolveFunctionName(naming, 'qsFolders-cr-func');
    expect(JSON.stringify(template)).toContain(`"FunctionName":"${foldersCrFunctionName}"`);
    expect(JSON.stringify(template)).toContain(`/aws/lambda/${foldersCrFunctionName}*`);
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });
});
