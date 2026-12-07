/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { RedshiftConnectionProps, SageMakerDomainConfig } from '@aws-mdaa/datazone-constructs';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  DataSourceDefaultsProps,
  DataSourceProps,
  ProjectConnectionProps,
  RedshiftSubscriptionTargetProps,
  SageMakerProjectProps,
  SagemakerProjectL3Construct,
} from '../lib';

const SECRET_ARN = 'arn:test-partition:secretsmanager:test-region:test-account:secret:test-secret';
const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:test-account:key/test-key-id';
const MANAGE_ACCESS_SSM_PATH = '/lakeformation-settings/datazone-manage-access-role-arn';

const secretRedshift: RedshiftConnectionProps = {
  workgroupName: 'customer-wg',
  host: 'customer-wg.test-account.test-region.redshift-serverless.amazonaws.com',
  databaseName: 'dev',
  authentication: { secretArn: SECRET_ARN },
};

interface ProjectOptions {
  readonly connections?: { [name: string]: ProjectConnectionProps };
  readonly dataSources?: { [name: string]: DataSourceProps };
  readonly subscriptionTargets?: { [name: string]: RedshiftSubscriptionTargetProps };
  readonly dataSourceDefaults?: DataSourceDefaultsProps;
  readonly metadataForms?: SageMakerProjectProps['metadataForms'];
}

describe('SagemakerProjectL3Construct Redshift', () => {
  let testApp: MdaaTestApp;
  let domainConfig: SageMakerDomainConfig;
  let roleHelper: MdaaRoleHelper;

  beforeEach(() => {
    testApp = new MdaaTestApp();
    domainConfig = new SageMakerDomainConfig(testApp.testStack, 'domain-config', {
      ssmParamBase: '/test-ssm',
      naming: testApp.naming,
    });
    roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);
  });

  const create = (options: ProjectOptions): Template => {
    new SagemakerProjectL3Construct(testApp.testStack, 'test-sm-construct', {
      naming: testApp.naming,
      roleHelper,
      domainConfig,
      projectProfiles: { 'test-profile': { environments: { DefaultDataLake: {} } } },
      projects: {
        customer: {
          profileName: 'test-profile',
          connections: options.connections ?? { 'customer-redshift': { redshift: secretRedshift } },
          dataSources: options.dataSources,
          subscriptionTargets: options.subscriptionTargets,
          dataSourceDefaults: options.dataSourceDefaults,
          metadataForms: options.metadataForms,
        },
      },
    });
    return Template.fromStack(testApp.testStack);
  };

  const monitorLogicalId = (template: Template): string =>
    Object.keys(template.findResources('Custom::EnvDeploymentMonitor'))[0];
  const connectionLogicalId = (template: Template): string =>
    Object.keys(template.findResources('AWS::DataZone::Connection'))[0];

  describe('connections', () => {
    it('creates the connection in the Tooling environment and publishes its ID', () => {
      const template = create({
        connections: { 'customer-redshift': { description: 'Customer warehouse', redshift: secretRedshift } },
      });

      template.resourceCountIs('AWS::DataZone::Connection', 1);
      template.hasResourceProperties('AWS::DataZone::Connection', {
        Description: 'Customer warehouse',
        EnvironmentIdentifier: { 'Fn::GetAtt': [monitorLogicalId(template), 'environmentId'] },
        Props: { RedshiftProperties: { Storage: { WorkgroupName: 'customer-wg' }, DatabaseName: 'dev' } },
      });
      template.hasResourceProperties('AWS::SSM::Parameter', {
        Name: testApp.naming.ssmPath('project/customer-connection-customer-redshift/connection-id'),
        Value: { 'Fn::GetAtt': [connectionLogicalId(template), 'ConnectionId'] },
      });
    });

    it("grants the project's user role decrypt on the secret's KMS key", () => {
      const template = create({
        connections: {
          'customer-redshift': {
            redshift: { ...secretRedshift, authentication: { secretArn: SECRET_ARN, secretKmsKeyArn: KMS_KEY_ARN } },
          },
        },
      });

      const policies = Object.values(
        template.findResources('AWS::IAM::Policy', {
          Properties: {
            PolicyDocument: {
              Statement: [
                Match.objectLike({
                  Action: 'kms:Decrypt',
                  Resource: KMS_KEY_ARN,
                  Condition: {
                    StringEquals: {
                      'kms:ViaService': {
                        'Fn::Join': ['', ['secretsmanager.', { Ref: 'AWS::Region' }, '.amazonaws.com']],
                      },
                    },
                  },
                }),
              ],
            },
          },
        }),
      );
      expect(policies).toHaveLength(1);
      // The policy is attached to the role the environment deployment monitor reports as the project's user role.
      expect(JSON.stringify(policies[0].Properties.Roles)).toContain(
        JSON.stringify({ 'Fn::GetAtt': [monitorLogicalId(template), 'userRoleArn'] }),
      );
    });

    it('names the project and the connection in validation errors', () => {
      expect(() =>
        create({
          connections: { 'customer-redshift': { redshift: { ...secretRedshift, clusterName: 'test-cluster' } } },
        }),
      ).toThrow(
        "Project 'customer': Redshift connection 'customer-redshift': specify exactly one of 'workgroupName' or 'clusterName'.",
      );
    });

    it('creates nothing Redshift-related without connections', () => {
      const template = create({ connections: {} });

      template.resourceCountIs('AWS::DataZone::Connection', 0);
      template.resourceCountIs('AWS::DataZone::SubscriptionTarget', 0);
      expect(JSON.stringify(template.toJSON())).not.toContain(MANAGE_ACCESS_SSM_PATH);
    });
  });

  describe('Redshift data sources', () => {
    it('imports over the connection with no environment and no Lake Formation grant', () => {
      const template = create({
        dataSources: {
          'customer-gold': {
            redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: 'customer_gold' }] },
            publishOnImport: false,
          },
        },
      });

      template.hasResourceProperties('AWS::DataZone::DataSource', {
        Type: 'REDSHIFT',
        ConnectionIdentifier: { 'Fn::GetAtt': [connectionLogicalId(template), 'ConnectionId'] },
        EnvironmentIdentifier: Match.absent(),
        PublishOnImport: false,
        Configuration: {
          RedshiftRunConfiguration: {
            RelationalFilterConfigurations: [{ DatabaseName: 'dev', SchemaName: 'customer_gold' }],
            RedshiftCredentialConfiguration: Match.absent(),
            RedshiftStorage: Match.absent(),
          },
        },
      });
      template.resourceCountIs('AWS::LakeFormation::PrincipalPermissions', 0);
    });

    it("is created after its connection's key grant, since DataZone reads the secret at creation", () => {
      const template = create({
        connections: {
          'customer-redshift': {
            redshift: { ...secretRedshift, authentication: { secretArn: SECRET_ARN, secretKmsKeyArn: KMS_KEY_ARN } },
          },
        },
        dataSources: {
          'customer-gold': {
            redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: 'customer_gold' }] },
          },
        },
      });

      const grantPolicies = Object.keys(
        template.findResources('AWS::IAM::Policy', {
          Properties: {
            PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: 'kms:Decrypt' })]) },
          },
        }),
      );
      expect(grantPolicies).toHaveLength(1);
      template.hasResource('AWS::DataZone::DataSource', { DependsOn: Match.arrayWith([grantPolicies[0]]) });
    });

    it('applies metadataForms, enableSetting and recommendation like a Glue data source', () => {
      const template = create({
        metadataForms: { CustomerForm: { fields: { owner: { type: 'String', required: true } } } },
        dataSources: {
          gold: {
            redshift: { connection: 'customer-redshift' },
            enableSetting: 'DISABLED',
            recommendation: { enableBusinessNameGeneration: true },
            metadataForms: { CustomerForm: { content: '{"owner":"customer-team"}' } },
          },
        },
      });

      template.hasResourceProperties('AWS::DataZone::DataSource', {
        Type: 'REDSHIFT',
        EnableSetting: 'DISABLED',
        Recommendation: { EnableBusinessNameGeneration: true },
        AssetFormsInput: [Match.objectLike({ FormName: 'CustomerForm', Content: '{"owner":"customer-team"}' })],
      });
    });

    it("imports every schema of the connection's database when relationalFilters is omitted", () => {
      const template = create({ dataSources: { all: { redshift: { connection: 'customer-redshift' } } } });

      template.hasResourceProperties('AWS::DataZone::DataSource', {
        Configuration: {
          RedshiftRunConfiguration: {
            RelationalFilterConfigurations: [{ DatabaseName: 'dev', SchemaName: Match.absent() }],
          },
        },
      });
    });

    it('prefers filter, then entry, then default filterExpressions, and applies the other defaults', () => {
      const include = { type: 'INCLUDE' as const, expression: 'dim_*' };
      const exclude = { type: 'EXCLUDE' as const, expression: 'tmp_*' };
      const template = create({
        dataSourceDefaults: {
          publishOnImport: true,
          schedule: { schedule: 'cron(0 6 * * ? *)' },
          filterExpressions: [{ type: 'INCLUDE', expression: 'default_*' }],
          autoImportDataQualityResult: false,
        },
        dataSources: {
          'entry-level': {
            redshift: {
              connection: 'customer-redshift',
              relationalFilters: [{ schemaName: 'a' }, { schemaName: 'b', filterExpressions: [exclude] }],
            },
            filterExpressions: [include],
          },
          'default-level': { redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: 'c' }] } },
        },
      });

      template.hasResourceProperties('AWS::DataZone::DataSource', {
        PublishOnImport: true,
        Schedule: { Schedule: 'cron(0 6 * * ? *)' },
        Configuration: {
          RedshiftRunConfiguration: {
            RelationalFilterConfigurations: [
              { SchemaName: 'a', FilterExpressions: [{ Type: 'INCLUDE', Expression: 'dim_*' }] },
              { SchemaName: 'b', FilterExpressions: [{ Type: 'EXCLUDE', Expression: 'tmp_*' }] },
            ],
          },
        },
      });
      template.hasResourceProperties('AWS::DataZone::DataSource', {
        Configuration: {
          RedshiftRunConfiguration: {
            RelationalFilterConfigurations: [
              { SchemaName: 'c', FilterExpressions: [{ Type: 'INCLUDE', Expression: 'default_*' }] },
            ],
          },
        },
      });
    });

    it.each(['iam', 'idc'] as const)('allows a data source over an %s connection', type => {
      const template = create({
        connections: { analysts: { redshift: { ...secretRedshift, authentication: { type } } } },
        dataSources: { analysts: { redshift: { connection: 'analysts' } } },
      });

      template.resourceCountIs('AWS::DataZone::DataSource', 1);
    });

    it("rejects a filter database other than the connection's", () => {
      expect(() =>
        create({
          dataSources: {
            gold: { redshift: { connection: 'customer-redshift', relationalFilters: [{ databaseName: 'prd' }] } },
          },
        }),
      ).toThrow(
        "Data source 'gold' in project 'customer': relationalFilters databaseName 'prd' does not match its " +
          "connection's databaseName 'dev'; DataZone only imports from the connection's database.",
      );
    });

    it("accepts a filter database differing only in case and uses the connection's spelling", () => {
      const template = create({
        dataSources: {
          gold: { redshift: { connection: 'customer-redshift', relationalFilters: [{ databaseName: 'DEV' }] } },
        },
      });

      template.hasResourceProperties('AWS::DataZone::DataSource', {
        Configuration: { RedshiftRunConfiguration: { RelationalFilterConfigurations: [{ DatabaseName: 'dev' }] } },
      });
    });

    it('skips the database check for values unresolved at synth', () => {
      expect(() =>
        create({
          dataSources: {
            gold: {
              redshift: {
                connection: 'customer-redshift',
                relationalFilters: [{ databaseName: '{{resolve:ssm:/test/db}}' }],
              },
            },
          },
        }),
      ).not.toThrow();
    });

    it('rejects an empty filter schemaName', () => {
      expect(() =>
        create({
          dataSources: {
            gold: { redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: '' }] } },
          },
        }),
      ).toThrow("Data source 'gold' in project 'customer': relationalFilters 'schemaName' must be 1-128 characters.");
    });

    it('rejects empty relationalFilters', () => {
      expect(() =>
        create({ dataSources: { gold: { redshift: { connection: 'customer-redshift', relationalFilters: [] } } } }),
      ).toThrow(/'redshift.relationalFilters' must not be empty when set/);
    });

    it('rejects an undeclared connection', () => {
      expect(() => create({ dataSources: { gold: { redshift: { connection: 'missing' } } } })).toThrow(
        "Data source 'gold' in project 'customer' references connection 'missing', which is not declared under this project's connections.",
      );
    });

    it('rejects autoImportDataQualityResult set on the entry', () => {
      expect(() =>
        create({
          dataSources: { gold: { redshift: { connection: 'customer-redshift' }, autoImportDataQualityResult: true } },
        }),
      ).toThrow(
        /\[autoImportDataQualityResult\] only apply to Glue data sources and cannot be set on a 'redshift' entry/,
      );
    });

    it('rejects a Redshift entry combined with databaseName', () => {
      expect(() =>
        create({ dataSources: { gold: { redshift: { connection: 'customer-redshift' }, databaseName: 'test_db' } } }),
      ).toThrow(/specify exactly one of 'databaseName', 's3' or 'redshift'/);
    });
  });

  describe('subscription targets', () => {
    const ssmManageAccessRoleRef = (template: Template): { Ref: string } => {
      const params = template.toJSON().Parameters as { [id: string]: { Default?: string } };
      const id = Object.keys(params).find(key => params[key].Default === MANAGE_ACCESS_SSM_PATH);
      expect(id).toBeDefined();
      return { Ref: id ?? '' };
    };

    it("materializes into the connection's database with the lakeformation-settings manage-access role", () => {
      const template = create({
        subscriptionTargets: { 'from-legacy': { connection: 'customer-redshift', schemaName: 'customer_sub_legacy' } },
      });

      template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', {
        Type: 'RedshiftServerlessSubscriptionTargetType',
        EnvironmentIdentifier: { 'Fn::GetAtt': [monitorLogicalId(template), 'environmentId'] },
        ManageAccessRole: ssmManageAccessRoleRef(template),
        AuthorizedPrincipals: [
          { 'Fn::Join': ['', ['datazone_env_', { 'Fn::GetAtt': [monitorLogicalId(template), 'environmentId'] }]] },
        ],
      });
    });

    it('uses an explicit manage-access role without reading SSM', () => {
      const template = create({
        subscriptionTargets: {
          'from-legacy': {
            connection: 'customer-redshift',
            schemaName: 'customer_sub_legacy',
            manageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-manage-access' },
          },
        },
      });

      template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', {
        ManageAccessRole: 'arn:test-partition:iam::test-account:role/test-manage-access',
      });
      expect(JSON.stringify(template.toJSON())).not.toContain(MANAGE_ACCESS_SSM_PATH);
    });

    it('publishes and subscribes on the same warehouse in separate schemas', () => {
      const template = create({
        dataSources: {
          gold: { redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: 'customer_gold' }] } },
        },
        subscriptionTargets: {
          'from-legacy': { connection: 'customer-redshift', schemaName: 'customer_sub_legacy' },
          'from-commercial': { connection: 'customer-redshift', schemaName: 'customer_sub_commercial' },
        },
      });

      template.resourceCountIs('AWS::DataZone::DataSource', 1);
      template.resourceCountIs('AWS::DataZone::SubscriptionTarget', 2);
    });

    it('allows the same schema name on another warehouse', () => {
      const template = create({
        connections: {
          'customer-redshift': { redshift: secretRedshift },
          'other-redshift': { redshift: { ...secretRedshift, workgroupName: 'other-wg' } },
        },
        dataSources: {
          gold: { redshift: { connection: 'customer-redshift', relationalFilters: [{ schemaName: 'shared' }] } },
        },
        subscriptionTargets: { 'into-other': { connection: 'other-redshift', schemaName: 'shared' } },
      });

      template.resourceCountIs('AWS::DataZone::SubscriptionTarget', 1);
    });

    it.each([
      ['a filter on the same schema', [{ schemaName: 'Customer_Sub_Legacy' }]],
      ['a filter without schemaName', undefined],
    ])('rejects a target schema covered by %s', (_label, relationalFilters) => {
      expect(() =>
        create({
          dataSources: { gold: { redshift: { connection: 'customer-redshift', relationalFilters } } },
          subscriptionTargets: {
            'from-legacy': { connection: 'customer-redshift', schemaName: 'customer_sub_legacy' },
          },
        }),
      ).toThrow(
        /Subscription target 'from-legacy' in project 'customer': schema 'customer_sub_legacy' of database 'dev' is also used by data source 'gold'/,
      );
    });

    it('rejects two targets on the same schema, even through different connections to one warehouse', () => {
      expect(() =>
        create({
          connections: {
            'customer-redshift': { redshift: secretRedshift },
            'customer-redshift-2': { redshift: secretRedshift },
          },
          subscriptionTargets: {
            first: { connection: 'customer-redshift', schemaName: 'customer_sub' },
            second: { connection: 'customer-redshift-2', schemaName: 'customer_sub' },
          },
        }),
      ).toThrow(/Subscription target 'second' in project 'customer': .* is also used by subscription target 'first'/);
    });

    const unresolvedWorkgroups = (targetWorkgroup: string) => () =>
      create({
        connections: {
          publish: { redshift: { ...secretRedshift, workgroupName: '{{resolve:ssm:/test/workgroup}}' } },
          subscribe: { redshift: { ...secretRedshift, workgroupName: targetWorkgroup } },
        },
        dataSources: { gold: { redshift: { connection: 'publish' } } },
        subscriptionTargets: { 'from-legacy': { connection: 'subscribe', schemaName: 'customer_sub' } },
      });

    it('treats two connections with the same unresolved workgroup reference as one warehouse', () => {
      expect(unresolvedWorkgroups('{{resolve:ssm:/test/workgroup}}')).toThrow(/is also used by data source 'gold'/);
    });

    it('treats different unresolved workgroup references as different warehouses', () => {
      expect(unresolvedWorkgroups('{{resolve:ssm:/test/other-workgroup}}')).not.toThrow();
    });

    it('treats connections with the same workgroup name but different hosts as different warehouses', () => {
      expect(() =>
        create({
          connections: {
            publish: { redshift: secretRedshift },
            subscribe: {
              redshift: {
                ...secretRedshift,
                host: 'customer-wg.other-account.test-region.redshift-serverless.amazonaws.com',
              },
            },
          },
          dataSources: { gold: { redshift: { connection: 'publish' } } },
          subscriptionTargets: { 'from-legacy': { connection: 'subscribe', schemaName: 'customer_sub' } },
        }),
      ).not.toThrow();
    });

    it('treats a workgroup connection and a cluster connection as different warehouses', () => {
      expect(() =>
        create({
          connections: {
            publish: { redshift: secretRedshift },
            subscribe: { redshift: { ...secretRedshift, workgroupName: undefined, clusterName: 'customer-wg' } },
          },
          dataSources: { gold: { redshift: { connection: 'publish' } } },
          subscriptionTargets: { 'from-legacy': { connection: 'subscribe', schemaName: 'customer_sub' } },
        }),
      ).not.toThrow();
    });

    it('resolves the connection access role and the target manage-access role from role references', () => {
      const template = create({
        connections: {
          'customer-redshift': {
            redshift: secretRedshift,
            accessRole: { arn: 'arn:test-partition:iam::other-account:role/test-access-role' },
          },
        },
        subscriptionTargets: {
          'from-legacy': {
            connection: 'customer-redshift',
            schemaName: 'customer_sub',
            manageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-manage-access' },
          },
        },
      });

      template.hasResourceProperties('AWS::DataZone::Connection', {
        AwsLocation: { AccessRole: 'arn:test-partition:iam::other-account:role/test-access-role' },
      });
      template.hasResourceProperties('AWS::DataZone::SubscriptionTarget', {
        ManageAccessRole: 'arn:test-partition:iam::test-account:role/test-manage-access',
      });
    });

    it('compares provisioned clusters by cluster name', () => {
      const cluster: RedshiftConnectionProps = {
        ...secretRedshift,
        workgroupName: undefined,
        clusterName: 'customer-cluster',
      };
      expect(() =>
        create({
          connections: { 'customer-cluster': { redshift: cluster } },
          dataSources: { gold: { redshift: { connection: 'customer-cluster' } } },
          subscriptionTargets: { 'from-legacy': { connection: 'customer-cluster', schemaName: 'customer_sub' } },
        }),
      ).toThrow(/is also used by data source 'gold'/);
    });

    it('rejects a connection that does not authenticate with a secret, naming the project', () => {
      expect(() =>
        create({
          connections: { analysts: { redshift: { ...secretRedshift, authentication: { type: 'idc' } } } },
          subscriptionTargets: { 'from-legacy': { connection: 'analysts', schemaName: 'customer_sub' } },
        }),
      ).toThrow(
        /^Project 'customer': Redshift subscription target 'from-legacy': its connection uses 'authentication.type: idc'/,
      );
    });

    it('rejects an undeclared connection', () => {
      expect(() =>
        create({ subscriptionTargets: { 'from-legacy': { connection: 'missing', schemaName: 'customer_sub' } } }),
      ).toThrow(/Subscription target 'from-legacy' in project 'customer' references connection 'missing'/);
    });
  });
});
