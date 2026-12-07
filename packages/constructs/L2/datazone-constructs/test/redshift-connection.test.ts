/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaResourceType } from '@aws-mdaa/naming';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { SecretValue, Token } from 'aws-cdk-lib';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  MdaaDatazoneRedshiftConnection,
  MdaaDatazoneRedshiftConnectionProps,
  RedshiftConnectionProps,
} from '../lib/redshift-connection';

const SECRET_ARN = 'arn:test-partition:secretsmanager:test-region:test-account:secret:test-secret-AbCdEf';
const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:test-account:key/test-key-id';
const ROLE_ARN = 'arn:test-partition:iam::test-account:role/test-access-role';
const PASSWORD_REF = '{{resolve:secretsmanager:test-secret:SecretString:password}}';

const baseRedshift: RedshiftConnectionProps = {
  workgroupName: 'test-workgroup',
  host: 'test-workgroup.test-account.test-region.redshift-serverless.amazonaws.com',
  databaseName: 'dev',
  authentication: { type: 'secret', secretArn: SECRET_ARN },
};

describe('MdaaDatazoneRedshiftConnection', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  const create = (
    redshift: Partial<RedshiftConnectionProps>,
    extra: Partial<MdaaDatazoneRedshiftConnectionProps> = {},
  ): MdaaDatazoneRedshiftConnection =>
    new MdaaDatazoneRedshiftConnection(testApp.testStack, 'test-connection', {
      naming: testApp.naming,
      name: 'test-redshift',
      domainIdentifier: 'test-domain-id',
      projectIdentifier: 'test-project-id',
      environmentIdentifier: 'test-env-id',
      redshift: { ...baseRedshift, ...redshift },
      ...extra,
    });

  describe('rendering', () => {
    it('creates a secret-authenticated Serverless connection with the default port', () => {
      const connection = create({}, { description: 'Customer warehouse' });

      const template = Template.fromStack(testApp.testStack);
      template.hasResourceProperties('AWS::DataZone::Connection', {
        Name: testApp.naming.withResourceType(MdaaResourceType.DATAZONE_CONNECTION).resourceName('test-redshift', 64),
        Description: 'Customer warehouse',
        DomainIdentifier: 'test-domain-id',
        ProjectIdentifier: 'test-project-id',
        EnvironmentIdentifier: 'test-env-id',
        EnableTrustedIdentityPropagation: Match.absent(),
        AwsLocation: Match.absent(),
        Props: {
          RedshiftProperties: {
            Storage: { WorkgroupName: 'test-workgroup' },
            Host: baseRedshift.host,
            Port: 5439,
            DatabaseName: 'dev',
            Credentials: { SecretArn: SECRET_ARN },
          },
        },
      });
      expect(connection.authenticationType).toBe('secret');
    });

    it('exposes the ConnectionId attribute, not the composite Ref', () => {
      const connection = create({});
      expect(testApp.testStack.resolve(connection.connectionId)).toEqual({
        'Fn::GetAtt': [expect.any(String), 'ConnectionId'],
      });
    });

    it('uses nameOverride verbatim as the connection name', () => {
      create({}, { nameOverride: 'Customer_Warehouse' });

      const template = Template.fromStack(testApp.testStack);
      template.hasResourceProperties('AWS::DataZone::Connection', { Name: 'Customer_Warehouse' });
    });

    it('rejects a nameOverride the connection Name pattern does not allow', () => {
      expect(() => create({}, { nameOverride: 'Customer Warehouse' })).toThrow(
        /^Redshift connection 'test-redshift': nameOverride 'Customer Warehouse' is invalid/,
      );
    });

    it('defaults authentication.type to secret', () => {
      const connection = create({ authentication: { secretArn: SECRET_ARN } });
      expect(connection.authenticationType).toBe('secret');
    });

    it('stores username and password credentials for usernamePassword', () => {
      create({ authentication: { type: 'usernamePassword', username: 'test_user', password: PASSWORD_REF } });

      const template = Template.fromStack(testApp.testStack);

      template.hasResourceProperties('AWS::DataZone::Connection', {
        Props: {
          RedshiftProperties: {
            Credentials: { UsernamePassword: { Username: 'test_user', Password: PASSWORD_REF } },
          },
        },
      });
    });

    it('stores no credentials for iam', () => {
      create({ authentication: { type: 'iam' } });

      const template = Template.fromStack(testApp.testStack);

      template.hasResourceProperties('AWS::DataZone::Connection', {
        EnableTrustedIdentityPropagation: Match.absent(),
        Props: { RedshiftProperties: { Credentials: Match.absent() } },
      });
    });

    it('enables trusted identity propagation for idc against a provisioned cluster', () => {
      create({ workgroupName: undefined, clusterName: 'test-cluster', port: 5440, authentication: { type: 'idc' } });

      const template = Template.fromStack(testApp.testStack);

      template.hasResourceProperties('AWS::DataZone::Connection', {
        EnableTrustedIdentityPropagation: true,
        Props: {
          RedshiftProperties: {
            Storage: { ClusterName: 'test-cluster' },
            Port: 5440,
            Credentials: Match.absent(),
          },
        },
      });
    });

    it('sets the cross-account access role', () => {
      create({}, { accessRoleArn: ROLE_ARN });

      const template = Template.fromStack(testApp.testStack);

      template.hasResourceProperties('AWS::DataZone::Connection', {
        AwsLocation: { AccessRole: ROLE_ARN },
      });
    });
  });

  describe('secret KMS key grant', () => {
    it('grants the role kms:Decrypt on the secret key through Secrets Manager only', () => {
      create(
        { authentication: { secretArn: SECRET_ARN, secretKmsKeyArn: KMS_KEY_ARN } },
        { grantDecryptRoleArn: 'arn:test-partition:iam::test-account:role/env-user-role' },
      );

      const template = Template.fromStack(testApp.testStack);

      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: ['env-user-role'],
        PolicyDocument: {
          Statement: [
            {
              Action: 'kms:Decrypt',
              Effect: 'Allow',
              Resource: KMS_KEY_ARN,
              Condition: {
                StringEquals: {
                  'kms:ViaService': { 'Fn::Join': ['', ['secretsmanager.', { Ref: 'AWS::Region' }, '.amazonaws.com']] },
                },
              },
            },
          ],
        },
      });
    });

    it('makes no grant without a role to grant', () => {
      create({ authentication: { secretArn: SECRET_ARN, secretKmsKeyArn: KMS_KEY_ARN } });

      const template = Template.fromStack(testApp.testStack);

      template.resourceCountIs('AWS::IAM::Policy', 0);
    });

    it('makes no grant without a key', () => {
      create({}, { grantDecryptRoleArn: 'arn:test-partition:iam::test-account:role/env-user-role' });

      const template = Template.fromStack(testApp.testStack);

      template.resourceCountIs('AWS::IAM::Policy', 0);
    });
  });

  describe('validation', () => {
    it.each([
      ['both', { clusterName: 'test-cluster' }],
      ['neither', { workgroupName: undefined }],
    ])('rejects %s of workgroupName and clusterName', (_label, redshift) => {
      expect(() => create(redshift)).toThrow(
        "Redshift connection 'test-redshift': specify exactly one of 'workgroupName' or 'clusterName'.",
      );
    });

    it('rejects an unknown authentication type', () => {
      expect(() => create({ authentication: { type: 'kerberos' as unknown as 'iam' } })).toThrow(
        /'authentication.type' 'kerberos' is invalid; expected one of secret, usernamePassword, iam, idc/,
      );
    });

    it.each([
      [
        'secretKmsKeyArn on iam',
        { type: 'iam', secretKmsKeyArn: KMS_KEY_ARN },
        /\[secretKmsKeyArn\] cannot be set with 'authentication.type: iam'/,
      ],
      [
        'secretArn on idc',
        { type: 'idc', secretArn: SECRET_ARN },
        /\[secretArn\] cannot be set with 'authentication.type: idc'/,
      ],
      [
        'username on secret',
        { type: 'secret', secretArn: SECRET_ARN, username: 'test_user' },
        /\[username\] cannot be set with 'authentication.type: secret'/,
      ],
      [
        'secretKmsKeyArn on usernamePassword',
        { type: 'usernamePassword', username: 'u', password: PASSWORD_REF, secretKmsKeyArn: KMS_KEY_ARN },
        /\[secretKmsKeyArn\] cannot be set with 'authentication.type: usernamePassword'/,
      ],
      ['a secret without secretArn', { type: 'secret' }, /'authentication.type: secret' requires \[secretArn\]/],
      [
        'usernamePassword without password',
        { type: 'usernamePassword', username: 'test_user' },
        /'authentication.type: usernamePassword' requires \[password\]/,
      ],
    ] as const)('rejects %s', (_label, authentication, error) => {
      expect(() => create({ authentication })).toThrow(error);
    });

    it('rejects a literal password and keeps it out of the error message', () => {
      let message = '';
      try {
        create({ authentication: { type: 'usernamePassword', username: 'test_user', password: 'hunter2' } });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/'password' must be a CloudFormation dynamic reference to Secrets Manager/);
      expect(message).not.toContain('hunter2');
    });

    it.each([
      [
        'an SSM parameter (how config resolves ssm:)',
        () => StringParameter.valueForStringParameter(testApp.testStack, '/test/password'),
      ],
      ['a literal SSM dynamic reference', () => '{{resolve:ssm:/test/password}}'],
      ['a Secrets Manager reference with a literal tail', () => `${PASSWORD_REF}hunter2`],
      ['a template parameter', () => Token.asString({ Ref: 'TestPassword' })],
    ])('rejects %s as the password', (_label, password) => {
      expect(() =>
        create({ authentication: { type: 'usernamePassword', username: 'test_user', password: password() } }),
      ).toThrow(/'password' must be a CloudFormation dynamic reference to Secrets Manager/);
    });

    it.each([
      ['a SecretValue', () => SecretValue.secretsManager('test-secret', { jsonField: 'password' }).unsafeUnwrap()],
      [
        'a SecretValue for a secret ARN token',
        () =>
          SecretValue.secretsManager(Token.asString({ Ref: 'TestSecretArn' }), {
            jsonField: 'password',
          }).unsafeUnwrap(),
      ],
    ])('accepts %s token as the password', (_label, password) => {
      expect(() =>
        create({ authentication: { type: 'usernamePassword', username: 'test_user', password: password() } }),
      ).not.toThrow();
    });

    it('rejects idc combined with an access role', () => {
      expect(() => create({ authentication: { type: 'idc' } }, { accessRoleArn: ROLE_ARN })).toThrow(
        /an access role cannot be combined with 'authentication.type: idc'/,
      );
    });

    it.each([
      ['databaseName', { databaseName: 'Dev' }, /'databaseName' value 'Dev' is invalid/],
      ['databaseName length', { databaseName: 'd'.repeat(65) }, /'databaseName' value '.*' is invalid/],
      [
        'workgroupName length',
        { workgroupName: 'wg' },
        /'workgroupName' value 'wg' is invalid; expected 3-64 characters/,
      ],
      [
        'clusterName characters',
        { workgroupName: undefined, clusterName: 'Test_Cluster' },
        /'clusterName' value 'Test_Cluster' is invalid/,
      ],
      ['host whitespace', { host: 'bad host' }, /'host' value 'bad host' is invalid/],
      ['port range', { port: 70000 }, /'port' value '70000' is invalid; expected an integer from 1 to 65535/],
      ['port integer', { port: 54.39 }, /'port' value '54.39' is invalid/],
      [
        'secretArn',
        { authentication: { secretArn: 'arn:test-partition:s3:::bucket' } },
        /'secretArn' value .* is invalid; expected a Secrets Manager secret ARN/,
      ],
      [
        'a KMS alias as secretKmsKeyArn',
        {
          authentication: {
            secretArn: SECRET_ARN,
            secretKmsKeyArn: 'arn:test-partition:kms:test-region:test-account:alias/test-alias',
          },
        },
        /'secretKmsKeyArn' value .* is invalid; expected a KMS key ARN \(not an alias\)/,
      ],
      [
        'username whitespace',
        { authentication: { type: 'usernamePassword', username: 'bad user', password: PASSWORD_REF } },
        /'username' value 'bad user' is invalid/,
      ],
    ] as const)('rejects an invalid %s', (_label, redshift, error) => {
      expect(() => create(redshift as Partial<RedshiftConnectionProps>)).toThrow(error);
    });

    it('rejects an access role that is not a role ARN', () => {
      expect(() => create({}, { accessRoleArn: 'test-role' })).toThrow(
        /'accessRoleArn' value 'test-role' is invalid; expected an IAM role ARN/,
      );
    });

    it('rejects a description longer than 128 characters', () => {
      expect(() => create({}, { description: 'd'.repeat(129) })).toThrow(
        /'description' must be at most 128 characters/,
      );
    });

    it('skips format checks for values unresolved at synth', () => {
      expect(() =>
        create(
          {
            workgroupName: '{{resolve:ssm:/test/workgroup-name}}',
            host: Token.asString({ Ref: 'TestHost' }),
            port: Token.asNumber({ Ref: 'TestPort' }),
            databaseName: 'dummy-value-for-/test/database-name',
            authentication: {
              secretArn: '{{resolve:ssm:/test/secret-arn}}',
              secretKmsKeyArn: '{{resolve:ssm:/test/secret-kms-key-arn}}',
            },
          },
          {
            description: Token.asString({ Ref: 'TestDescription' }),
            accessRoleArn: '{{resolve:ssm:/test/access-role-arn}}',
          },
        ),
      ).not.toThrow();
    });
  });
});
