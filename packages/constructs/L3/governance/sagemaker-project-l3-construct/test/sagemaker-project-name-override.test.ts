/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { RedshiftConnectionProps, SageMakerDomainConfig } from '@aws-mdaa/datazone-constructs';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { SageMakerProjectProps, SagemakerProjectL3Construct } from '../lib';

const redshift: RedshiftConnectionProps = {
  workgroupName: 'customer-wg',
  host: 'customer-wg.test-account.test-region.redshift-serverless.amazonaws.com',
  databaseName: 'dev',
  authentication: { secretArn: 'arn:test-partition:secretsmanager:test-region:test-account:secret:test-secret' },
};

describe('SagemakerProjectL3Construct nameOverride', () => {
  const synth = (project: Omit<SageMakerProjectProps, 'profileName'>): Template => {
    const testApp = new MdaaTestApp();
    new SagemakerProjectL3Construct(testApp.testStack, 'test-sm-construct', {
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(testApp.testStack, testApp.naming),
      domainConfig: new SageMakerDomainConfig(testApp.testStack, 'domain-config', {
        ssmParamBase: '/test-ssm',
        naming: testApp.naming,
      }),
      projectProfiles: { 'test-profile': { environments: { DefaultDataLake: {} } } },
      projects: { customer: { profileName: 'test-profile', ...project } },
    });
    return Template.fromStack(testApp.testStack);
  };

  const fullProject = ({ withOverrides }: { withOverrides: boolean }): Omit<SageMakerProjectProps, 'profileName'> => ({
    connections: { 'customer-redshift': { redshift, nameOverride: withOverrides ? 'CustomerWarehouse' : undefined } },
    dataSources: {
      gold: {
        redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: 'customer_gold' }] },
        nameOverride: withOverrides ? 'Customer Gold' : undefined,
      },
      glue: { databaseName: 'test_db', nameOverride: withOverrides ? 'Customer Glue Catalog' : undefined },
      raw: { s3: { bucketName: 'test-bucket' }, nameOverride: withOverrides ? 'raw_landing' : undefined },
    },
    subscriptionTargets: {
      'from-legacy': {
        connection: 'customer-redshift',
        schemaName: 'customer_sub_legacy',
        nameOverride: withOverrides ? 'Legacy domain subscriptions' : undefined,
      },
    },
  });

  const namesByLogicalId = (template: Template, type: string): { [logicalId: string]: unknown } =>
    Object.fromEntries(
      Object.entries(template.findResources(type)).map(([logicalId, resource]) => [
        logicalId,
        resource.Properties.Name,
      ]),
    );

  it('uses each nameOverride verbatim', () => {
    const template = synth(fullProject({ withOverrides: true }));

    expect(Object.values(namesByLogicalId(template, 'AWS::DataZone::Connection')).sort()).toEqual([
      'CustomerWarehouse',
      'raw_landing',
    ]);
    expect(Object.values(namesByLogicalId(template, 'AWS::DataZone::DataSource')).sort()).toEqual([
      'Customer Glue Catalog',
      'Customer Gold',
    ]);
    template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', { Name: 'Legacy domain subscriptions' });
  });

  it('keeps logical IDs, so data sources and subscription targets are renamed in place', () => {
    const generated = synth(fullProject({ withOverrides: false }));
    const overridden = synth(fullProject({ withOverrides: true }));

    ['AWS::DataZone::DataSource', 'AWS::DataZone::SubscriptionTarget', 'AWS::DataZone::Connection'].forEach(type => {
      expect(Object.keys(namesByLogicalId(overridden, type)).sort()).toEqual(
        Object.keys(namesByLogicalId(generated, type)).sort(),
      );
    });
    expect(namesByLogicalId(overridden, 'AWS::DataZone::DataSource')).not.toEqual(
      namesByLogicalId(generated, 'AWS::DataZone::DataSource'),
    );
  });

  it.each([
    [
      'a connection',
      { connections: { 'customer-redshift': { redshift, nameOverride: 'Customer Warehouse' } } },
      /^Project 'customer': Redshift connection 'customer-redshift': nameOverride 'Customer Warehouse' is invalid/,
    ],
    [
      'an s3 data source',
      { dataSources: { raw: { s3: { bucketName: 'test-bucket' }, nameOverride: 'raw landing' } } },
      /^Project 'customer': S3 connection 'raw': nameOverride 'raw landing' is invalid/,
    ],
    [
      'a glue data source',
      { dataSources: { glue: { databaseName: 'test_db', nameOverride: '' } } },
      /^Data source 'glue' in project 'customer': nameOverride '' is invalid; expected 1-256 characters/,
    ],
    [
      'a subscription target',
      {
        connections: { 'customer-redshift': { redshift } },
        subscriptionTargets: {
          'from-legacy': { connection: 'customer-redshift', schemaName: 'sub', nameOverride: 't'.repeat(257) },
        },
      },
      /^Project 'customer': Redshift subscription target 'from-legacy': nameOverride '.*' is invalid/,
    ],
  ])('rejects an invalid nameOverride on %s, naming the project and entry', (_label, project, error) => {
    expect(() => synth(project as Omit<SageMakerProjectProps, 'profileName'>)).toThrow(error);
  });

  it.each([
    [
      'connections, counting s3 data sources',
      {
        connections: { 'customer-redshift': { redshift, nameOverride: 'Shared' } },
        dataSources: { raw: { s3: { bucketName: 'test-bucket' }, nameOverride: 'Shared' } },
      },
      "Project 'customer': connections.customer-redshift and dataSources.raw both get connection name 'Shared'",
    ],
    [
      'data sources',
      {
        dataSources: {
          first: { databaseName: 'db_one', nameOverride: 'Shared' },
          second: { databaseName: 'db_two', nameOverride: 'Shared' },
        },
      },
      "Project 'customer': dataSources.first and dataSources.second both get data source name 'Shared'",
    ],
    [
      'subscription targets',
      {
        connections: { 'customer-redshift': { redshift } },
        subscriptionTargets: {
          first: { connection: 'customer-redshift', schemaName: 'sub_one', nameOverride: 'Shared' },
          second: { connection: 'customer-redshift', schemaName: 'sub_two', nameOverride: 'Shared' },
        },
      },
      "Project 'customer': subscriptionTargets.first and subscriptionTargets.second both get subscription target name 'Shared'",
    ],
  ])('rejects duplicate nameOverrides among %s', (_label, project, error) => {
    expect(() => synth(project as Omit<SageMakerProjectProps, 'profileName'>)).toThrow(error);
  });

  it('rejects a connections entry and an s3 data source with the same key, which generate the same name', () => {
    expect(() =>
      synth({
        connections: { shared: { redshift } },
        dataSources: { shared: { s3: { bucketName: 'test-bucket' } } },
      }),
    ).toThrow(/^Project 'customer': connections.shared and dataSources.shared both get connection name '.*shared'/);
  });

  it('allows the same nameOverride on resources of different types', () => {
    expect(() =>
      synth({
        connections: { 'customer-redshift': { redshift, nameOverride: 'Customer' } },
        dataSources: { gold: { redshift: { connection: 'customer-redshift' }, nameOverride: 'Customer' } },
      }),
    ).not.toThrow();
  });
});
