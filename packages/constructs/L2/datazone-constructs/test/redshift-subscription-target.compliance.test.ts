/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { MdaaDatazoneRedshiftConnection, MdaaDatazoneRedshiftSubscriptionTarget } from '../lib';

describe('MDAA Compliance Stack Tests', () => {
  describe('MdaaDatazoneRedshiftSubscriptionTarget', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    const connection = new MdaaDatazoneRedshiftConnection(stack, 'test-redshift-connection', {
      naming: testApp.naming,
      name: 'test-redshift',
      domainIdentifier: 'dzd_testdomain',
      projectIdentifier: 'prjtest123',
      environmentIdentifier: 'envtest123',
      redshift: {
        clusterName: 'test-cluster',
        host: 'test-cluster.test-account.test-region.redshift.amazonaws.com',
        databaseName: 'dev',
        authentication: {
          secretArn: 'arn:test-partition:secretsmanager:test-region:test-account:secret:test-secret',
        },
      },
    });

    new MdaaDatazoneRedshiftSubscriptionTarget(stack, 'test-redshift-subscription-target', {
      naming: testApp.naming,
      name: 'test-target',
      domainIdentifier: 'dzd_testdomain',
      environmentIdentifier: 'envtest123',
      connection,
      schemaName: 'test_sub',
      manageAccessRoleArn: 'arn:test-partition:iam::test-account:role/test-manage-access',
    });

    testApp.checkCdkNagCompliance(testApp.testStack);
  });
});
