/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper, MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { DataOpsProjectL3Construct, DataOpsProjectL3ConstructProps } from '../lib';
import * as path from 'node:path';

const REMOTE_ACCOUNT = '222222222222';
const roleArn = (name: string, account = 'test-account') => `arn:test-partition:iam::${account}:role/${name}`;
const ssoRoleArn = (name: string) =>
  `arn:test-partition:iam::test-account:role/aws-reserved/sso.amazonaws.com/test-region/AWSReservedSSO_${name}_0123456789abcdef`;

const LOCAL_ETL: MdaaRoleRef = { arn: roleArn('local-etl') };
const REMOTE_ETL_ARN = roleArn('remote-etl', REMOTE_ACCOUNT);
const REMOTE_ETL: MdaaRoleRef = { arn: REMOTE_ETL_ARN };
const ADMIN: MdaaRoleRef = { arn: roleArn('admin') };
const CATALOG_KEY_SSM_PATH = '/glue-catalog-settings/catalog-kms-key';

interface ProjectRoles {
  readonly projectExecutionRoleRefs: MdaaRoleRef[];
  readonly dataEngineerRoleRefs?: MdaaRoleRef[];
  readonly dataAdminRoleRefs?: MdaaRoleRef[];
  readonly glueCatalogKmsKeyArn?: string;
  readonly executionGrantLevel?: boolean | 'read' | 'write' | 'super';
  readonly createDataAdminOwners?: boolean;
}

interface CfnResource {
  readonly Type: string;
  readonly Properties: Record<string, unknown>;
}

interface PolicyStatementJson {
  readonly Sid?: string;
  readonly Effect: string;
  readonly Principal?: unknown;
  readonly Resource?: unknown;
  readonly Condition?: Record<string, Record<string, unknown>>;
}

describe('DataOps Project cross-account and immutable role references', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  const createProject = (roles: ProjectRoles) => {
    const props: DataOpsProjectL3ConstructProps = {
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(
        testApp.testStack,
        testApp.naming,
        path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
      ),
      projectExecutionRoleRefs: roles.projectExecutionRoleRefs,
      dataEngineerRoleRefs: roles.dataEngineerRoleRefs ?? [],
      dataAdminRoleRefs: roles.dataAdminRoleRefs ?? [ADMIN],
      glueCatalogKmsKeyArn: roles.glueCatalogKmsKeyArn,
      ...(roles.createDataAdminOwners && {
        sagemaker: {
          domainConfigSSMParam: '/test/sagemaker/config',
          project: { profileName: 'test-profile' },
          createDataAdminOwners: true,
        },
      }),
      databases: {
        shared_db: {
          description: 'Shared database',
          locationBucketName: 'transformed-bucket',
          locationPrefix: 'shared_db',
          lakeFormation: {
            createReadWriteGrantsForProjectExecutionRoles: roles.executionGrantLevel ?? true,
            createSuperGrantsForDataAdminRoles: true,
            createReadGrantsForDataEngineerRoles: true,
          },
        },
      },
    };
    new DataOpsProjectL3Construct(testApp.testStack, 'test-construct', props);
    return Template.fromStack(testApp.testStack);
  };

  const resources = (template: Template, type: string): CfnResource[] =>
    Object.values(template.findResources(type)) as CfnResource[];

  const roleResolverRefIds = (template: Template): unknown[] =>
    resources(template, 'AWS::CloudFormation::CustomResource')
      .map(resource => resource.Properties.roleRef as { refId?: string } | undefined)
      .filter(roleRef => roleRef !== undefined)
      .map(roleRef => roleRef.refId);

  const catalogKeyPolicies = (template: Template): CfnResource[] =>
    Object.entries(template.findResources('AWS::IAM::ManagedPolicy'))
      .filter(([logicalId]) => logicalId.startsWith('catalogkeyaccesspolicy'))
      .map(([, resource]) => resource as CfnResource);

  const catalogKeyPolicyRoles = (template: Template): unknown[] => {
    const policies = catalogKeyPolicies(template);
    expect(policies).toHaveLength(1);
    return policies[0].Properties.Roles as unknown[];
  };

  const lakeFormationPrincipals = (template: Template, kind: 'DataLocation' | 'Database' | 'Table'): unknown[] =>
    resources(template, 'AWS::LakeFormation::PrincipalPermissions')
      .filter(resource => (resource.Properties.Resource as Record<string, unknown>)[kind] !== undefined)
      .map(
        resource =>
          (resource.Properties.Principal as { DataLakePrincipalIdentifier: unknown }).DataLakePrincipalIdentifier,
      );

  const databasePermissionsOf = (template: Template, principal: string): unknown[] =>
    resources(template, 'AWS::LakeFormation::PrincipalPermissions')
      .filter(resource => (resource.Properties.Resource as Record<string, unknown>).Database !== undefined)
      .filter(
        resource =>
          (resource.Properties.Principal as { DataLakePrincipalIdentifier: unknown }).DataLakePrincipalIdentifier ===
          principal,
      )
      .map(resource => resource.Properties.Permissions);

  const projectBucketStatements = (template: Template): PolicyStatementJson[] => {
    const policies = resources(template, 'AWS::S3::BucketPolicy').filter(policy =>
      JSON.stringify(policy.Properties.Bucket).includes('Bucketproject'),
    );
    expect(policies).toHaveLength(1);
    return (policies[0].Properties.PolicyDocument as { Statement: PolicyStatementJson[] }).Statement;
  };

  const statementsGranting = (statements: PolicyStatementJson[], arn: string) =>
    statements.filter(statement => JSON.stringify(statement.Principal ?? {}).includes(arn));

  const expectWarning = (pattern: string) =>
    Annotations.fromStack(testApp.testStack).hasWarning('*', Match.stringLikeRegexp(pattern));

  describe('catalog-key-access policy', () => {
    test('attaches to a mutable execution role and skips an SSO role referenced by ARN', () => {
      const template = createProject({
        projectExecutionRoleRefs: [LOCAL_ETL, { arn: ssoRoleArn('Analyst'), sso: true }],
      });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
      expectWarning('unmodifiableExecutionRole:ProjectExRoles-1');
    });

    test('skips an SSO role referenced by permission set name', () => {
      const template = createProject({
        projectExecutionRoleRefs: [LOCAL_ETL, { name: 'Analyst', sso: true }],
      });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
    });

    test('skips an IAM Identity Center role referenced by ARN without the sso flag', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL, { arn: ssoRoleArn('Analyst') }] });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
    });

    test('imports a modifiable role known only at deploy time by name rather than by ARN', () => {
      // fromRoleArn would take the first path segment of a deploy-time ARN as the name.
      const template = createProject({ projectExecutionRoleRefs: [{ id: 'AROALOCALEXAMPLE' }] });

      expect(catalogKeyPolicyRoles(template)).toEqual([{ 'Fn::GetAtt': ['RoleResProjectExRoles0', 'name'] }]);
    });

    test('still grants the SSO and immutable roles it skips data location access and database and table grants', () => {
      const ssoArn = ssoRoleArn('Analyst');
      const immutableArn = roleArn('managed-elsewhere');
      const template = createProject({
        projectExecutionRoleRefs: [LOCAL_ETL, { arn: ssoArn, sso: true }, { arn: immutableArn, immutable: true }],
      });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
      for (const kind of ['DataLocation', 'Database', 'Table'] as const) {
        expect(lakeFormationPrincipals(template, kind)).toEqual(expect.arrayContaining([ssoArn, immutableArn]));
      }
    });

    test('skips a role marked immutable', () => {
      const template = createProject({
        projectExecutionRoleRefs: [LOCAL_ETL, { arn: roleArn('managed-elsewhere'), immutable: true }],
      });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
    });

    test('skips a role in another account', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL, REMOTE_ETL] });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
      expectWarning('unmodifiableExecutionRole:ProjectExRoles-1');
    });

    test('creates neither the policy nor the catalog key lookup when every execution role is immutable', () => {
      const template = createProject({ projectExecutionRoleRefs: [REMOTE_ETL, { name: 'Analyst', sso: true }] });

      expect(catalogKeyPolicies(template)).toHaveLength(0);
      expect(JSON.stringify(template.toJSON().Parameters ?? {})).not.toContain(CATALOG_KEY_SSM_PATH);
    });

    test('looks up the catalog key from SSM when glueCatalogKmsKeyArn is unset', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL] });

      expect(catalogKeyPolicyRoles(template)).toEqual(['local-etl']);
      expect(JSON.stringify(template.toJSON().Parameters ?? {})).toContain(CATALOG_KEY_SSM_PATH);
    });

    test('uses the configured catalog key without an SSM lookup', () => {
      const keyArn = 'arn:test-partition:kms:test-region:test-account:key/catalog-key';
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL], glueCatalogKmsKeyArn: keyArn });

      const statements = catalogKeyPolicies(template)[0].Properties.PolicyDocument as {
        Statement: PolicyStatementJson[];
      };
      expect(statements.Statement.map(statement => statement.Resource)).toEqual([keyArn]);
      expect(JSON.stringify(template.toJSON().Parameters ?? {})).not.toContain(CATALOG_KEY_SSM_PATH);
    });
  });

  describe('cross-account role referenced by literal ARN', () => {
    test('needs no deploy-time role lookup', () => {
      const template = createProject({
        projectExecutionRoleRefs: [REMOTE_ETL],
        dataEngineerRoleRefs: [{ arn: roleArn('remote-engineer', REMOTE_ACCOUNT) }],
        dataAdminRoleRefs: [ADMIN, { arn: roleArn('remote-admin', REMOTE_ACCOUNT) }],
      });

      expect(roleResolverRefIds(template)).toEqual(['DataAdmin-0']);
    });

    test('receives data location access and database and table grants by ARN', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL, REMOTE_ETL] });

      expect(lakeFormationPrincipals(template, 'DataLocation')).toEqual([roleArn('local-etl'), REMOTE_ETL_ARN]);
      expect(lakeFormationPrincipals(template, 'Database')).toContain(REMOTE_ETL_ARN);
      expect(lakeFormationPrincipals(template, 'Table')).toContain(REMOTE_ETL_ARN);
    });

    test('is granted the project bucket by ARN principal and excluded from the default deny by ARN', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL, REMOTE_ETL] });
      const statements = projectBucketStatements(template);

      expect(statementsGranting(statements, REMOTE_ETL_ARN).map(statement => statement.Sid)).toEqual([
        '/deployment_Read',
        '/data_ReadWrite',
        '/temp_ReadWrite',
        'BucketAllowCrossAccount',
      ]);
      const deny = statements.find(statement => statement.Sid === 'BucketDeny');
      expect(JSON.stringify(deny?.Condition)).toContain(REMOTE_ETL_ARN);
    });

    test('is granted by ARN when id, arn and name are all supplied', () => {
      const template = createProject({
        projectExecutionRoleRefs: [{ id: 'AROAREMOTEEXAMPLE', arn: REMOTE_ETL_ARN, name: 'remote-etl' }],
      });
      const statements = projectBucketStatements(template);

      expect(roleResolverRefIds(template)).toEqual(['DataAdmin-0']);
      expect(statementsGranting(statements, REMOTE_ETL_ARN)).not.toHaveLength(0);
      expect(JSON.stringify(statements)).not.toContain('AROAREMOTEEXAMPLE');
    });

    test('as a data admin gets the database super grant without DROP, which Lake Formation rejects across accounts', () => {
      const remoteAdminArn = roleArn('remote-admin', REMOTE_ACCOUNT);
      const template = createProject({
        projectExecutionRoleRefs: [LOCAL_ETL],
        dataAdminRoleRefs: [ADMIN, { arn: remoteAdminArn }],
      });
      const databasePermissions = (principal: string) =>
        resources(template, 'AWS::LakeFormation::PrincipalPermissions')
          .filter(resource => (resource.Properties.Resource as Record<string, unknown>).Database !== undefined)
          .filter(
            resource =>
              (resource.Properties.Principal as { DataLakePrincipalIdentifier: unknown })
                .DataLakePrincipalIdentifier === principal,
          )
          .map(resource => resource.Properties.Permissions);

      expect(databasePermissions(remoteAdminArn)).toEqual([['DESCRIBE', 'CREATE_TABLE', 'ALTER']]);
      expect(databasePermissions(roleArn('admin'))).toEqual([['DESCRIBE', 'CREATE_TABLE', 'ALTER', 'DROP']]);
      expectWarning('crossAccountDatabasePermission:data-admins-shared_db:DataAdmin-1');
    });

    test('as an execution role at grant level super gets the database grant without DROP', () => {
      const template = createProject({
        projectExecutionRoleRefs: [LOCAL_ETL, REMOTE_ETL],
        executionGrantLevel: 'super',
      });

      expect(databasePermissionsOf(template, REMOTE_ETL_ARN)).toEqual([['DESCRIBE', 'CREATE_TABLE', 'ALTER']]);
      expect(databasePermissionsOf(template, roleArn('local-etl'))).toEqual([
        ['DESCRIBE', 'CREATE_TABLE', 'ALTER', 'DROP'],
      ]);
      expectWarning('crossAccountDatabasePermission:execution-roles-shared_db:ProjectExRoles-1');
    });

    test('as a data admin made a DataZone project owner is flagged with a warning', () => {
      createProject({
        projectExecutionRoleRefs: [LOCAL_ETL],
        dataAdminRoleRefs: [ADMIN, { arn: roleArn('remote-admin', REMOTE_ACCOUNT) }],
        createDataAdminOwners: true,
      });

      const warnings = Annotations.fromStack(testApp.testStack).findWarning(
        '*',
        Match.stringLikeRegexp('crossAccountProjectOwner:DataAdmin-1'),
      );
      expect(warnings).toHaveLength(1);
    });
  });

  describe('same-account role', () => {
    test('keeps the aws:userId conditions resolved by the deploy-time lookup', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL] });
      const temp = projectBucketStatements(template).find(statement => statement.Sid === '/temp_ReadWrite');

      expect(roleResolverRefIds(template)).toEqual(['DataAdmin-0', 'ProjectExRoles-0']);
      expect(temp?.Principal).toEqual({ AWS: '*' });
      expect(JSON.stringify(temp?.Condition)).toContain('RoleResProjectExRoles0');
    });

    test('is still asked only for its ARN in Lake Formation grants', () => {
      const template = createProject({ projectExecutionRoleRefs: [LOCAL_ETL] });

      expect(lakeFormationPrincipals(template, 'Database')).toContain(roleArn('local-etl'));
    });
  });
});
