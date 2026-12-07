/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { MdaaDatazoneRedshiftConnection } from '../lib';

describe('MDAA Compliance Stack Tests', () => {
  describe('MdaaDatazoneRedshiftConnection', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    new MdaaDatazoneRedshiftConnection(stack, 'test-redshift-connection', {
      naming: testApp.naming,
      name: 'test-redshift',
      domainIdentifier: 'dzd_testdomain',
      projectIdentifier: 'prjtest123',
      environmentIdentifier: 'envtest123',
      redshift: {
        workgroupName: 'test-workgroup',
        host: 'test-workgroup.test-account.test-region.redshift-serverless.amazonaws.com',
        databaseName: 'dev',
        authentication: {
          secretArn: 'arn:test-partition:secretsmanager:test-region:test-account:secret:test-secret',
          secretKmsKeyArn: 'arn:test-partition:kms:test-region:test-account:key/test-key-id',
        },
      },
      grantDecryptRoleArn: 'arn:test-partition:iam::test-account:role/env-user-role',
    });

    testApp.checkCdkNagCompliance(testApp.testStack);
  });
});
