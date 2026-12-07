/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaResourceType } from '@aws-mdaa/naming';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { MdaaDatazoneRedshiftConnection, RedshiftConnectionProps } from '../lib/redshift-connection';
import {
  MdaaDatazoneRedshiftSubscriptionTarget,
  MdaaDatazoneRedshiftSubscriptionTargetProps,
} from '../lib/redshift-subscription-target';

const SECRET_ARN = 'arn:test-partition:secretsmanager:test-region:test-account:secret:test-secret-AbCdEf';
const MANAGE_ACCESS_ROLE_ARN = 'arn:test-partition:iam::test-account:role/test-manage-access';

describe('MdaaDatazoneRedshiftSubscriptionTarget', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  const connection = (redshift: Partial<RedshiftConnectionProps> = {}): MdaaDatazoneRedshiftConnection =>
    new MdaaDatazoneRedshiftConnection(testApp.testStack, 'test-connection', {
      naming: testApp.naming,
      name: 'test-redshift',
      domainIdentifier: 'test-domain-id',
      projectIdentifier: 'test-project-id',
      environmentIdentifier: 'test-env-id',
      redshift: {
        workgroupName: 'test-workgroup',
        host: 'test-host',
        databaseName: 'dev',
        authentication: { secretArn: SECRET_ARN },
        ...redshift,
      },
    });

  const create = (
    props: Partial<MdaaDatazoneRedshiftSubscriptionTargetProps> & { connection: MdaaDatazoneRedshiftConnection },
  ): MdaaDatazoneRedshiftSubscriptionTarget =>
    new MdaaDatazoneRedshiftSubscriptionTarget(testApp.testStack, 'test-target', {
      naming: testApp.naming,
      name: 'from-legacy',
      domainIdentifier: 'test-domain-id',
      environmentIdentifier: 'test-env-id',
      schemaName: 'customer_sub_legacy',
      manageAccessRoleArn: MANAGE_ACCESS_ROLE_ARN,
      ...props,
    });

  it('creates a Serverless subscription target on the connection workgroup, database and secret', () => {
    create({ connection: connection() });

    const template = Template.fromStack(testApp.testStack);

    template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', {
      Name: testApp.naming
        .withResourceType(MdaaResourceType.DATAZONE_SUBSCRIPTION_TARGET)
        .resourceName('from-legacy', 256),
      DomainIdentifier: 'test-domain-id',
      EnvironmentIdentifier: 'test-env-id',
      Provider: 'Amazon SageMaker',
      Type: 'RedshiftServerlessSubscriptionTargetType',
      ApplicableAssetTypes: ['RedshiftTableAssetType', 'RedshiftViewAssetType'],
      AuthorizedPrincipals: ['datazone_env_test-env-id'],
      ManageAccessRole: MANAGE_ACCESS_ROLE_ARN,
      SubscriptionTargetConfig: [
        {
          FormName: 'RedshiftServerlessSubscriptionTargetConfigForm',
          Content: JSON.stringify({
            databaseName: 'dev',
            schemaName: 'customer_sub_legacy',
            secretManagerArn: SECRET_ARN,
            workgroupName: 'test-workgroup',
          }),
        },
      ],
    });
  });

  it('uses the provisioned-cluster type and form for a cluster connection', () => {
    create({ connection: connection({ workgroupName: undefined, clusterName: 'test-cluster' }) });

    const template = Template.fromStack(testApp.testStack);

    template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', {
      Type: 'RedshiftSubscriptionTargetType',
      SubscriptionTargetConfig: [
        {
          FormName: 'RedshiftSubscriptionTargetConfigForm',
          Content: JSON.stringify({
            databaseName: 'dev',
            schemaName: 'customer_sub_legacy',
            secretManagerArn: SECRET_ARN,
            clusterIdentifier: 'test-cluster',
          }),
        },
      ],
    });
  });

  it('uses nameOverride verbatim as the target name', () => {
    create({ connection: connection(), nameOverride: 'Legacy domain subscriptions' });

    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', { Name: 'Legacy domain subscriptions' });
  });

  it('accepts custom asset types', () => {
    create({ connection: connection(), applicableAssetTypes: ['RedshiftTableAssetType'] });

    const template = Template.fromStack(testApp.testStack);

    template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', {
      ApplicableAssetTypes: ['RedshiftTableAssetType'],
    });
  });

  it.each([
    ['iam', { authentication: { type: 'iam' } }],
    ['idc', { authentication: { type: 'idc' } }],
    [
      'usernamePassword',
      {
        authentication: {
          type: 'usernamePassword',
          username: 'test_user',
          password: '{{resolve:secretsmanager:test-secret:SecretString:password}}',
        },
      },
    ],
  ] as const)('rejects a connection that authenticates with %s', (type, redshift) => {
    expect(() => create({ connection: connection(redshift) })).toThrow(
      `Redshift subscription target 'from-legacy': its connection uses 'authentication.type: ${type}', but a ` +
        "subscription target needs the connection's secret; use a connection with 'authentication.type: secret'.",
    );
  });

  it('rejects an empty schemaName', () => {
    expect(() => create({ connection: connection(), schemaName: ' ' })).toThrow(/'schemaName' must not be empty/);
  });

  it('rejects empty applicableAssetTypes', () => {
    expect(() => create({ connection: connection(), applicableAssetTypes: [] })).toThrow(
      /'applicableAssetTypes' must not be empty when set/,
    );
  });
});
