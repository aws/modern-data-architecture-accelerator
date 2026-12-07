/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { SagemakerProjectL3Construct, SagemakerProjectL3ConstructProps } from '../lib';

describe('MDAA Compliance Stack Tests', () => {
  describe('SagemakerProject', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    const constructProps: SagemakerProjectL3ConstructProps = {
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      domainConfigSSMParam: '/test-param',
      projectProfiles: {
        'compliance-profile': {
          environments: {
            DefaultDataLake: {},
          },
        },
      },
      projects: {
        'compliance-project': {
          profileName: 'compliance-profile',
          glossaries: {
            CustomerGlossary: {
              description: 'Standard business terms',
              terms: {
                Segment: { description: 'Customer segment classification' },
                ChurnRisk: { description: 'Likelihood a customer churns', relatesTo: ['Segment'] },
              },
            },
          },
          metadataForms: {
            CustomerForm: {
              description: 'Customer metadata',
              fields: {
                customerName: { type: 'String', required: true, searchable: ['TECHNICAL'] },
                customerSegment: { type: 'String', glossaryId: 'CustomerGlossary.Segment' },
              },
            },
          },
          dataSourceDefaults: {
            publishOnImport: true,
            enableSetting: 'ENABLED',
            schedule: { schedule: 'cron(0 6 * * ? *)', timezone: 'UTC' },
            recommendation: { enableBusinessNameGeneration: true },
          },
          dataSources: {
            'compliance-glue-source': {
              databaseName: 'compliance_db',
              filterExpressions: [{ type: 'INCLUDE', expression: 'dim_*' }],
              metadataForms: {
                CustomerForm: { content: '{"customerName":"unknown"}' },
              },
            },
            'compliance-s3-source': {
              s3: {
                bucketName: 'compliance-test-bucket',
                prefix: 'raw/',
                registerS3AccessGrantLocation: true,
                s3AccessGrantLocationId: 'compliance-access-grant-location-id',
              },
            },
            'compliance-redshift-source': {
              redshift: { connection: 'compliance-redshift', relationalFilters: [{ schemaName: 'compliance_gold' }] },
            },
          },
          connections: {
            'compliance-redshift': {
              redshift: {
                workgroupName: 'compliance-wg',
                host: 'compliance-wg.test-account.test-region.redshift-serverless.amazonaws.com',
                databaseName: 'dev',
                authentication: {
                  secretArn: 'arn:test-partition:secretsmanager:test-region:test-account:secret:compliance-secret',
                  secretKmsKeyArn: 'arn:test-partition:kms:test-region:test-account:key/compliance-key-id',
                },
              },
            },
          },
          subscriptionTargets: {
            'compliance-target': { connection: 'compliance-redshift', schemaName: 'compliance_sub' },
          },
        },
      },
    };

    new SagemakerProjectL3Construct(stack, 'teststack', constructProps);
    testApp.checkCdkNagCompliance(testApp.testStack);

    const template = Template.fromStack(testApp.testStack);

    console.log(JSON.stringify(template.toJSON(), null, '\t'));
  });

  describe('SagemakerProject cross-account domain (domainConfigSSMParam as ARN)', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    const constructProps: SagemakerProjectL3ConstructProps = {
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      domainConfigSSMParam: 'arn:aws:ssm:test-region:123456789012:parameter/test-param',
      // No local projectProfiles: the profile is resolved by reading its id from the domain
      // account's SSM parameter. Locally creating a project profile here would also try to
      // publish its id under this cross-account ARN as a literal SSM parameter Name, which
      // CloudFormation rejects -- a separate, pre-existing limitation unrelated to this test.
      projects: {
        'compliance-project': {
          profileName: 'compliance-profile',
          metadataForms: {
            CustomerForm: {
              description: 'Customer metadata',
              fields: {
                customerName: { type: 'String', required: true, searchable: ['TECHNICAL'] },
              },
            },
          },
        },
      },
    };

    new SagemakerProjectL3Construct(stack, 'teststack', constructProps);
    testApp.checkCdkNagCompliance(testApp.testStack);
  });
});
