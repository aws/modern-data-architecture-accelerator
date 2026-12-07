/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { SageMakerDomainConfig } from '@aws-mdaa/datazone-constructs';
import { MdaaRoleHelper, MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { DataOpsProjectL3Construct, DataOpsProjectL3ConstructProps } from '../lib';
import { DataOpsProjectUtils } from '../lib/dataops-project-utils';
// nosemgrep
import * as path from 'path';

describe('DataOps Project Edge Cases', () => {
  const testApp = new MdaaTestApp();

  const testGlueRoleRef: MdaaRoleRef = {
    id: 'test-glue-role-id',
  };

  test('should throw error when both datazone and sagemaker are defined', () => {
    const stack = new Stack(testApp, 'test-both-error-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      datazone: {
        project: {
          domainConfigSSMParam: '/test/datazone/config',
          domainUnit: '/test-unit',
        },
      },
      sagemaker: {
        domainConfigSSMParam: '/test/sagemaker/config',
        project: {
          profileName: 'test-profile',
        },
      },
    };

    expect(() => {
      new DataOpsProjectL3Construct(stack, 'test-construct', props);
    }).toThrow('Only one of datazone or sagemaker properties should be defined');
  });

  test('should throw error when connection references non-existent security group', () => {
    const stack = new Stack(testApp, 'test-connection-error-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      securityGroupConfigs: {
        'existing-sg': {
          vpcId: 'vpc-123',
        },
      },
      connections: {
        'test-connection': {
          connectionType: 'JDBC',
          physicalConnectionRequirements: {
            availabilityZone: 'us-east-1a',
            subnetId: 'subnet-123',
            projectSecurityGroupNames: ['non-existent-sg'],
          },
        },
      },
    };

    expect(() => {
      new DataOpsProjectL3Construct(stack, 'test-construct', props);
    }).toThrow('Non-existant project security group name specified');
  });

  test('should throw error when creating DataZone datasource without DataZone project', () => {
    const stack = new Stack(testApp, 'test-datasource-error-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      databases: {
        'test-db': {
          description: 'Test database',
          createDatazoneDatasource: true,
        },
      },
    };

    expect(() => {
      new DataOpsProjectL3Construct(stack, 'test-construct', props);
    }).toThrow('DataZone/SageMaker Project must be defined if creating a DataZone Data Source');
  });

  test('applies S3 lifecycle rules to the project bucket when lifecycleConfiguration is provided', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-lifecycle-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      lifecycleConfiguration: [
        {
          id: 'expire-temp',
          status: 'Enabled',
          prefix: 'temp/',
          expirationdays: 7,
          abortIncompleteMultipartUploadAfter: 7,
        },
        {
          id: 'archive-data',
          status: 'Enabled',
          prefix: 'data/',
          transitions: [
            { days: 90, storageClass: 'STANDARD_IA' },
            { days: 365, storageClass: 'GLACIER' },
          ],
          noncurrentVersionExpirationDays: 90,
          noncurrentVersionsToRetain: 3,
        },
      ],
    };

    new DataOpsProjectL3Construct(stack, 'test-construct', props);
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            Id: 'expire-temp',
            Status: 'Enabled',
            Prefix: 'temp/',
            ExpirationInDays: 7,
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
          }),
          Match.objectLike({
            Id: 'archive-data',
            Status: 'Enabled',
            Prefix: 'data/',
            Transitions: Match.arrayWith([
              Match.objectLike({ StorageClass: 'STANDARD_IA', TransitionInDays: 90 }),
              Match.objectLike({ StorageClass: 'GLACIER', TransitionInDays: 365 }),
            ]),
            NoncurrentVersionExpiration: Match.objectLike({ NoncurrentDays: 90, NewerNoncurrentVersions: 3 }),
          }),
        ]),
      },
    });
  });

  test('project bucket has no lifecycle configuration when none is provided', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-no-lifecycle-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
    };

    new DataOpsProjectL3Construct(stack, 'test-construct', props);
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::S3::Bucket', Match.objectLike({ LifecycleConfiguration: Match.absent() }));
  });

  test('should create SageMaker resources when sagemaker prop is defined', () => {
    const stack = new Stack(testApp, 'test-sagemaker-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      sagemaker: {
        domainConfigSSMParam: '/test/sagemaker/config',
        project: {
          profileName: 'test-profile',
        },
      },
    };

    const construct = new DataOpsProjectL3Construct(stack, 'test-construct', props);
    expect(construct).toBeDefined();
  });

  test('should create SageMaker resources when sagemaker.domainConfig is a direct SageMakerDomainConfig object', () => {
    const stack = new Stack(testApp, 'test-sagemaker-domain-config-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      sagemaker: {
        domainConfig: new SageMakerDomainConfig(stack, 'test-domain-config', {
          naming: testApp.naming,
          ssmParamBase: '/test/sagemaker/config',
          glueCatalogKmsKeyArns: [],
        }),
        project: {
          profileName: 'test-profile',
        },
      },
    };

    const construct = new DataOpsProjectL3Construct(stack, 'test-construct', props);
    expect(construct).toBeDefined();
  });

  test("applies sagemaker.project.dataSourceDefaults to the project's own database-backed data source", () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-sagemaker-db-defaults-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: app.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      sagemaker: {
        domainConfigSSMParam: '/test/sagemaker/config',
        project: {
          profileName: 'test-profile',
          dataSourceDefaults: {
            publishOnImport: true,
            enableSetting: 'ENABLED',
            schedule: { schedule: 'cron(0 6 * * ? *)', timezone: 'UTC' },
            recommendation: { enableBusinessNameGeneration: true },
            autoImportDataQualityResult: false,
            filterExpressions: [{ type: 'INCLUDE', expression: 'dim_*' }],
          },
        },
      },
      databases: {
        'test-db': {
          description: 'Test database',
          createSagemakerDatasource: true,
        },
      },
    };

    const construct = new DataOpsProjectL3Construct(stack, 'test-construct', props);
    expect(construct).toBeDefined();

    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::DataZone::DataSource', {
      PublishOnImport: true,
      EnableSetting: 'ENABLED',
      Schedule: { Schedule: 'cron(0 6 * * ? *)', Timezone: 'UTC' },
      Recommendation: { EnableBusinessNameGeneration: true },
      Configuration: {
        GlueRunConfiguration: Match.objectLike({
          AutoImportDataQualityResult: false,
          RelationalFilterConfigurations: [
            Match.objectLike({ FilterExpressions: [{ Type: 'INCLUDE', Expression: 'dim_*' }] }),
          ],
        }),
      },
    });
  });

  describe('databases.<db>.datasourceNameOverride', () => {
    const build = (
      databases: DataOpsProjectL3ConstructProps['databases'],
      dataSources?: NonNullable<DataOpsProjectL3ConstructProps['sagemaker']>['project']['dataSources'],
    ): Template => {
      const app = new MdaaTestApp();
      const stack = new Stack(app, 'test-datasource-name-override-stack');
      new DataOpsProjectL3Construct(stack, 'test-construct', {
        naming: app.naming,
        roleHelper: new MdaaRoleHelper(
          stack,
          app.naming,
          path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
        ),
        projectExecutionRoleRefs: [testGlueRoleRef],
        dataEngineerRoleRefs: [],
        dataAdminRoleRefs: [],
        sagemaker: {
          domainConfigSSMParam: '/test/sagemaker/config',
          project: { profileName: 'test-profile', dataSources },
        },
        databases,
      });
      return Template.fromStack(stack);
    };

    test('names the database data source verbatim', () => {
      const template = build({
        'test-db': {
          description: 'Test database',
          createSagemakerDatasource: true,
          datasourceNameOverride: 'Fraud Transactions',
        },
      });

      template.hasResourceProperties('AWS::DataZone::DataSource', { Name: 'Fraud Transactions' });
    });

    test('uses the generated name without an override', () => {
      const template = build({ 'test-db': { description: 'Test database', createSagemakerDatasource: true } });

      template.hasResourceProperties('AWS::DataZone::DataSource', {
        Name: new MdaaTestApp().naming.withResourceType(MdaaResourceType.DATAZONE_DATASOURCE).resourceName('test-db'),
      });
    });

    test('rejects two databases with the same override', () => {
      expect(() =>
        build({
          'first-db': {
            description: 'First database',
            createSagemakerDatasource: true,
            datasourceNameOverride: 'Shared',
          },
          'second-db': {
            description: 'Second database',
            createSagemakerDatasource: true,
            datasourceNameOverride: 'Shared',
          },
        }),
      ).toThrow(
        "DataOps project: databases.first-db and databases.second-db both get data source name 'Shared'; names must be unique.",
      );
    });

    test('rejects an invalid override, naming the database', () => {
      expect(() =>
        build({
          'test-db': { description: 'Test database', createSagemakerDatasource: true, datasourceNameOverride: '' },
        }),
      ).toThrow(/^Database 'test-db' data source: nameOverride '' is invalid; expected 1-256 characters/);
    });

    test('rejects a name shared with a sagemaker.project data source', () => {
      expect(() =>
        build(
          {
            'test-db': {
              description: 'Test database',
              createSagemakerDatasource: true,
              datasourceNameOverride: 'Shared',
            },
          },
          { external: { databaseName: 'external_db', nameOverride: 'Shared' } },
        ),
      ).toThrow(
        "DataOps project: databases.test-db and sagemaker.project.dataSources.external both get data source name 'Shared'; names must be unique.",
      );
    });

    test('rejects a database and a sagemaker.project data source with the same key, which generate the same name', () => {
      expect(() =>
        build(
          { shared: { description: 'Test database', createSagemakerDatasource: true } },
          { shared: { databaseName: 'external_db' } },
        ),
      ).toThrow(
        /^DataOps project: databases.shared and sagemaker.project.dataSources.shared both get data source name/,
      );
    });

    test('ignores an s3 entry, which names a connection rather than a data source', () => {
      expect(() =>
        build(
          {
            'test-db': {
              description: 'Test database',
              createSagemakerDatasource: true,
              datasourceNameOverride: 'Shared',
            },
          },
          { raw: { s3: { bucketName: 'test-bucket' }, nameOverride: 'Shared' } },
        ),
      ).not.toThrow();
    });
  });

  test('should create SageMaker resources with createDataAdminOwners', () => {
    const stack = new Stack(testApp, 'test-sagemaker-owners-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const testAdminRoleRef: MdaaRoleRef = {
      id: 'test-admin-role-id',
    };

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [testAdminRoleRef],
      sagemaker: {
        domainConfigSSMParam: '/test/sagemaker/config',
        project: {
          profileName: 'test-profile',
        },
        createDataAdminOwners: true,
      },
    };

    const construct = new DataOpsProjectL3Construct(stack, 'test-construct', props);
    expect(construct).toBeDefined();
  });

  test('DataOpsProjectUtils.createProjectSSMParam should create SSM parameter', () => {
    const stack = new Stack(testApp, 'test-utils-stack');

    DataOpsProjectUtils.createProjectSSMParam(stack, testApp.naming, 'test-project', 'test-key', 'test-value');

    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Value: 'test-value',
    });
  });

  test('should handle connections with both securityGroupIdList and projectSecurityGroupNames', () => {
    const stack = new Stack(testApp, 'test-connection-mixed-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      testApp.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      securityGroupConfigs: {
        'project-sg': {
          vpcId: 'vpc-123',
        },
      },
      connections: {
        'test-connection': {
          connectionType: 'JDBC',
          physicalConnectionRequirements: {
            availabilityZone: 'us-east-1a',
            subnetId: 'subnet-123',
            securityGroupIdList: ['sg-external-123'],
            projectSecurityGroupNames: ['project-sg'],
          },
        },
      },
    };

    const construct = new DataOpsProjectL3Construct(stack, 'test-construct', props);
    expect(construct).toBeDefined();
  });

  test('should handle database with datazone datasource', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-datazone-user-role-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: app.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      datazone: {
        project: {
          domainConfigSSMParam: '/test/datazone/config',
          domainUnit: '/test-unit',
        },
      },
      databases: {
        'test-db': {
          description: 'Test database',
          createDatazoneDatasource: true,
        },
      },
    };

    const construct = new DataOpsProjectL3Construct(stack, 'test-construct', props);
    expect(construct).toBeDefined();

    // The DataZone (V1) user role must not be granted Lake Formation permissions as a
    // side effect of project creation. That grant is reserved for SMUS/SageMaker env
    // user roles, which are provisioned differently and not exposed via this role.
    const template = Template.fromStack(stack);
    const lfGrants = template.findResources('AWS::LakeFormation::PrincipalPermissions');
    const dzUserRoleGrants = Object.values(lfGrants).filter(resource => {
      const getAttTarget = resource.Properties?.Principal?.DataLakePrincipalIdentifier?.['Fn::GetAtt']?.[0];
      return typeof getAttTarget === 'string' && getAttTarget.toLowerCase().includes('dzuserrole');
    });
    expect(dzUserRoleGrants).toHaveLength(0);

    // DataZone (non-SMUS) mode has no dataSourceDefaults to resolve, so the ?? true
    // fallback must still apply, and the optional run/publish fields must stay absent.
    template.hasResourceProperties('AWS::DataZone::DataSource', {
      PublishOnImport: Match.absent(),
      EnableSetting: Match.absent(),
      Schedule: Match.absent(),
      Recommendation: Match.absent(),
      Configuration: Match.objectLike({
        GlueRunConfiguration: Match.objectLike({
          AutoImportDataQualityResult: true,
          RelationalFilterConfigurations: [Match.objectLike({ FilterExpressions: Match.absent() })],
        }),
      }),
    });
  });

  test('forwards datazone project nameOverride verbatim to the DataZone project', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-datazone-name-override-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: app.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      datazone: {
        project: {
          domainConfigSSMParam: '/test/datazone/config',
          domainUnit: '/test-unit',
          nameOverride: 'Fraud Analytics Sandbox',
        },
      },
    };

    new DataOpsProjectL3Construct(stack, 'test-construct', props);
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::DataZone::Project', {
      Name: 'Fraud Analytics Sandbox',
    });
  });

  test('keeps the MDAA-derived DataZone project name when nameOverride is omitted', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-datazone-derived-name-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: app.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      datazone: {
        project: {
          domainConfigSSMParam: '/test/datazone/config',
          domainUnit: '/test-unit',
        },
      },
    };

    new DataOpsProjectL3Construct(stack, 'test-construct', props);
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::DataZone::Project', {
      Name: app.naming.withResourceType(MdaaResourceType.DATAZONE_PROJECT).resourceName(undefined, 64),
    });
  });

  test('should tag Athena workgroup with DataZone tags when datazoneResources is defined', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-athena-dz-tags-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: app.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
      datazone: {
        project: {
          domainConfigSSMParam: '/test/datazone/config',
          domainUnit: '/test-unit',
        },
      },
    };

    new DataOpsProjectL3Construct(stack, 'test-construct', props);
    const template = Template.fromStack(stack);

    // When datazoneResources is defined, the Athena workgroup should have DataZone tags
    const workgroups = template.findResources('AWS::Athena::WorkGroup');
    const workgroupKeys = Object.keys(workgroups);
    expect(workgroupKeys.length).toBeGreaterThan(0);

    const workgroup = workgroups[workgroupKeys[0]];
    const tags: { Key: string }[] = workgroup.Properties?.Tags ?? [];
    const dzTagKeys = tags.map(t => t.Key).filter(k => typeof k === 'string' && k.startsWith('AmazonDataZone'));
    expect(dzTagKeys).toEqual(
      expect.arrayContaining(['AmazonDataZoneEnvironment', 'AmazonDataZoneProject', 'AmazonDataZoneDomain']),
    );
  });

  test('should not tag Athena workgroup with DataZone tags when datazoneResources is undefined', () => {
    const app = new MdaaTestApp();
    const stack = new Stack(app, 'test-athena-no-dz-tags-stack');
    const roleHelper = new MdaaRoleHelper(
      stack,
      app.naming,
      path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
    );

    const props: DataOpsProjectL3ConstructProps = {
      naming: app.naming,
      roleHelper,
      projectExecutionRoleRefs: [testGlueRoleRef],
      dataEngineerRoleRefs: [],
      dataAdminRoleRefs: [],
    };

    new DataOpsProjectL3Construct(stack, 'test-construct', props);
    const template = Template.fromStack(stack);

    const workgroups = template.findResources('AWS::Athena::WorkGroup');
    for (const [, resource] of Object.entries(workgroups)) {
      const tags: { Key: string }[] = resource.Properties?.Tags ?? [];
      const dzTagKeys = tags.map(t => t.Key).filter(k => k.startsWith('AmazonDataZone'));
      expect(dzTagKeys).toHaveLength(0);
    }
  });
});
