/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { GrantProps, LakeFormationAccessControlL3Construct, NamedPrincipalProps } from '../lib';
import * as path from 'node:path';

const LOCAL_ARN = 'arn:test-partition:iam::test-account:role/local-admin';
const REMOTE_ARN = 'arn:test-partition:iam::222222222222:role/remote-admin';

describe('Lake Formation database grants to a principal in another account', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  const createGrants = (principals: NamedPrincipalProps, grant: Partial<GrantProps> = {}): Template => {
    new LakeFormationAccessControlL3Construct(testApp.testStack, 'test-construct', {
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(
        testApp.testStack,
        testApp.naming,
        path.dirname(require.resolve('@aws-mdaa/iam-role-helper/package.json')),
      ),
      grants: {
        admins: {
          database: 'test-database',
          databasePermissions: LakeFormationAccessControlL3Construct.DATABASE_SUPER_PERMISSIONS,
          databaseGrantablePermissions: LakeFormationAccessControlL3Construct.DATABASE_SUPER_PERMISSIONS,
          tablePermissions: LakeFormationAccessControlL3Construct.TABLE_SUPER_PERMISSIONS,
          principals,
          ...grant,
        },
      },
    });
    return Template.fromStack(testApp.testStack);
  };

  const grantsFor = (template: Template, principal: unknown, kind: 'Database' | 'Table') =>
    Object.values(template.findResources('AWS::LakeFormation::PrincipalPermissions'))
      .map(resource => resource.Properties)
      .filter(p => p.Resource[kind] !== undefined)
      .filter(p => JSON.stringify(p.Principal.DataLakePrincipalIdentifier) === JSON.stringify(principal));

  test('leaves DROP out of the database grant, which Lake Formation rejects across accounts, and warns', () => {
    const template = createGrants({ local: { role: { arn: LOCAL_ARN } }, remote: { role: { arn: REMOTE_ARN } } });

    const [remote] = grantsFor(template, REMOTE_ARN, 'Database');
    expect(remote.Permissions).toEqual(['DESCRIBE', 'CREATE_TABLE', 'ALTER']);
    expect(remote.PermissionsWithGrantOption).toEqual(['DESCRIBE', 'CREATE_TABLE', 'ALTER']);
    Annotations.fromStack(testApp.testStack).hasWarning(
      '*',
      Match.stringLikeRegexp('crossAccountDatabasePermission:admins:remote'),
    );
  });

  test('leaves ALL out as well and names both permissions in the warning', () => {
    const template = createGrants(
      { remote: { role: { arn: REMOTE_ARN } } },
      { databasePermissions: ['DESCRIBE', 'DROP', 'ALL'], databaseGrantablePermissions: ['ALL'] },
    );

    const [remote] = grantsFor(template, REMOTE_ARN, 'Database');
    expect(remote.Permissions).toEqual(['DESCRIBE']);
    expect(remote.PermissionsWithGrantOption ?? []).toEqual([]);
    const warnings = Annotations.fromStack(testApp.testStack).findWarning(
      '*',
      Match.stringLikeRegexp('crossAccountDatabasePermission:admins:remote'),
    );
    // One warning for the grant, naming what either list lost, rather than one per list.
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0].entry.data)).toContain('does not grant DROP or ALL on a');
  });

  test('grants no grant option when databaseGrantablePermissions is unset', () => {
    const template = createGrants(
      { remote: { role: { arn: REMOTE_ARN } } },
      { databaseGrantablePermissions: undefined },
    );

    const [remote] = grantsFor(template, REMOTE_ARN, 'Database');
    expect(remote.Permissions).toEqual(['DESCRIBE', 'CREATE_TABLE', 'ALTER']);
    expect(remote.PermissionsWithGrantOption ?? []).toEqual([]);
  });

  test('passes a grant Lake Formation allows across accounts through unchanged, without a warning', () => {
    const template = createGrants(
      { remote: { role: { arn: REMOTE_ARN } } },
      {
        databasePermissions: LakeFormationAccessControlL3Construct.DATABASE_READ_PERMISSIONS,
        databaseGrantablePermissions: undefined,
      },
    );

    const [remote] = grantsFor(template, REMOTE_ARN, 'Database');
    expect(remote.Permissions).toEqual(LakeFormationAccessControlL3Construct.DATABASE_READ_PERMISSIONS);
    expect(
      Annotations.fromStack(testApp.testStack).findWarning(
        '*',
        Match.stringLikeRegexp('crossAccountDatabasePermission'),
      ),
    ).toHaveLength(0);
  });

  test('keeps DROP for a same-account principal', () => {
    const template = createGrants({ local: { role: { arn: LOCAL_ARN } }, remote: { role: { arn: REMOTE_ARN } } });

    const [local] = grantsFor(template, LOCAL_ARN, 'Database');
    expect(local.Permissions).toEqual(LakeFormationAccessControlL3Construct.DATABASE_SUPER_PERMISSIONS);
  });

  test('keeps the table grant for a principal in another account unchanged', () => {
    const template = createGrants({ remote: { role: { arn: REMOTE_ARN } } });

    const [table] = grantsFor(template, REMOTE_ARN, 'Table');
    expect(table.Permissions).toEqual(LakeFormationAccessControlL3Construct.TABLE_SUPER_PERMISSIONS);
  });

  test('treats a principal whose ARN is known only at deploy time as same-account', () => {
    // An id-only reference resolves its ARN through the role lookup, so the account is a token.
    const template = createGrants({ lookedUp: { role: { refId: 'looked-up', id: 'AROAEXAMPLEID' } } });

    const databaseGrants = Object.values(template.findResources('AWS::LakeFormation::PrincipalPermissions'))
      .map(resource => resource.Properties)
      .filter(p => p.Resource.Database !== undefined);
    expect(databaseGrants).toHaveLength(1);
    expect(databaseGrants[0].Permissions).toEqual(LakeFormationAccessControlL3Construct.DATABASE_SUPER_PERMISSIONS);
  });
});
