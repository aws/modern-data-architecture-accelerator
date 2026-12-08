/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { DataZoneL3Construct, DataZoneL3ConstructProps } from '../lib';
import { Stack } from 'aws-cdk-lib';

describe('MDAA Compliance Stack Tests', () => {
  describe('DataZone', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    const constructProps: DataZoneL3ConstructProps = {
      glueCatalogKmsKeyArn: 'test-key-arn',
      lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
      crossAccountStacks: {
        '12312421': { 'test-region': new Stack(testApp, 'testextrastack') },
      },
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      dataZoneDomains: {
        'test-domain': {
          description: 'Description of DZ Test Domain',
          singleSignOnType: 'DISABLED',
          userAssignment: 'MANUAL',
          dataAdminRole: {
            name: 'test',
          },
          users: {
            test1: {
              iamRole: {
                name: 'test1',
              },
            },
            test2: {
              ssoId: 'test-sso',
            },
          },
          groups: {
            testgroup1: {
              ssoId: 'test-group-sso',
            },
          },
          ownerUsers: ['test1'],
          ownerGroups: ['testgroup1'],
          domainUnits: {
            'test-domain-unit': {
              ownerUsers: ['test1'],
              ownerGroups: ['testgroup1'],
              domainUnits: {
                'test-domain-unit2': {
                  ownerUsers: ['test2'],
                },
              },
            },
          },
          associatedAccounts: {
            test1: {
              account: '12312421',
              glueCatalogKmsKeyArn: 'test-associated-key-arn',
              lakeformationManageAccessRoleArn: 'arn:test-partition:iam::test-account:role/test-role',
            },
          },
        },
      },
    };

    new DataZoneL3Construct(stack, 'teststack', constructProps);
    testApp.checkCdkNagCompliance(testApp.testStack);

    const template = Template.fromStack(testApp.testStack);

    test('Validate if Domain is created', () => {
      template.resourceCountIs('AWS::DataZone::Domain', 1);
    });

    test('Validate if KMS is created and used for the domain', () => {
      template.hasResourceProperties('AWS::DataZone::Domain', {
        KmsKeyIdentifier: {
          'Fn::GetAtt': ['teststacktestdomaincmkF602D0BB', 'Arn'],
        },
      });
    });
  });

  describe('SageMaker', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    const constructProps: DataZoneL3ConstructProps = {
      lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
      glueCatalogKmsKeyArn: 'test-key-arn',
      crossAccountStacks: {
        '12312421': { 'test-region': new Stack(testApp, 'testextrastack') },
        '1231241224': { 'test-region': new Stack(testApp, 'testextrastack2') },
      },
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      sageMakerDomains: {
        'test-domain': {
          description: 'Description of DZ Test Domain',
          userAssignment: 'MANUAL',
          tooling: {
            vpcId: 'vpc-test789',
            subnetIds: ['subnet-test5', 'subnet-test6'],
          },
          dataAdminRole: {
            name: 'test',
          },
          users: {
            test1: {
              iamRole: {
                name: 'test1',
              },
            },
            test2: {
              ssoId: 'test-sso',
            },
          },
          groups: {
            testgroup1: {
              ssoId: 'test-group-sso',
            },
          },
          ownerUsers: ['test1'],
          ownerAccounts: ['test-account1'],
          ownerGroups: ['testgroup1'],
          domainUnits: {
            'test-domain-unit': {
              ownerUsers: ['test1'],
              ownerGroups: ['testgroup1'],
              domainUnits: {
                'test-domain-unit2': {
                  ownerAccounts: ['test-account2'],
                  ownerUsers: ['test2'],
                },
              },
            },
          },
          associatedAccounts: {
            'test-account1': {
              account: '12312421',
              glueCatalogKmsKeyArn: 'test-associated-key-arn',
              createCdkUser: true,
              lakeformationManageAccessRoleArn: 'arn:test-partition:iam::test-account:role/test-role',
              tooling: {
                vpcId: 'vpc-test123',
                subnetIds: ['subnet-test1', 'subnet-test2'],
              },
            },
            'test-account2': {
              account: '1231241224',
              glueCatalogKmsKeyArn: 'test-associated-key-arn',
              createCdkUser: true,
              lakeformationManageAccessRoleArn: 'arn:test-partition:iam::test-account:role/test-role',
              tooling: {
                vpcId: 'vpc-test456',
                subnetIds: ['subnet-test3', 'subnet-test4'],
              },
            },
          },
        },
      },
    };

    new DataZoneL3Construct(stack, 'teststack', constructProps);
    testApp.checkCdkNagCompliance(testApp.testStack);

    const template = Template.fromStack(testApp.testStack);

    test('Validate if Domain is created', () => {
      template.resourceCountIs('AWS::DataZone::Domain', 1);
    });

    test('Validate if KMS is created and used for the domain', () => {
      template.hasResourceProperties('AWS::DataZone::Domain', {
        KmsKeyIdentifier: {
          'Fn::GetAtt': ['teststacktestdomaincmkF602D0BB', 'Arn'],
        },
      });
    });
  });

  describe('DataZone Error Cases', () => {
    test('Should throw error for invalid user configuration', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const invalidProps: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            users: {
              invalidUser: {}, // Neither iamRole nor ssoId
            },
          },
        },
      };

      expect(() => {
        new DataZoneL3Construct(stack, 'invalid-user-test', invalidProps);
      }).toThrow('One of user iamRole or ssoId must be specified');
    });

    test('Should throw error for unknown owner user', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const invalidProps: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            users: {
              validUser: { ssoId: 'test-sso' },
            },
            ownerUsers: ['unknownUser'], // User not in users list
          },
        },
      };

      expect(() => {
        new DataZoneL3Construct(stack, 'unknown-owner-test', invalidProps);
      }).toThrow('Unknown owner user unknownUser on domain test-domain');
    });

    test('Should throw error for unknown owner account', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const invalidProps: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {
          '12312421': { 'test-region': new Stack(testApp, 'teststack1') },
        },
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            associatedAccounts: {
              testAccount: {
                account: '12312421',
                glueCatalogKmsKeyArn: 'test-key',
                lakeformationManageAccessRoleArn: 'test-role-arn',
              },
            },
            ownerAccounts: ['unknownAccount'], // Account not in associatedAccounts
          },
        },
      };

      expect(() => {
        new DataZoneL3Construct(stack, 'unknown-owner-account-test', invalidProps);
      }).toThrow('Unknown owner account cdk user unknownAccount on domain test-domain');
    });

    test('Should throw when associated account without cross account stack', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const propsWithMissingStack: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {}, // Empty cross account stacks
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            associatedAccounts: {
              'test-account2': {
                account: '1231241224', // Account not in crossAccountStacks
                glueCatalogKmsKeyArn: 'test-key',
                lakeformationManageAccessRoleArn: 'test-role-arn',
              },
            },
          },
        },
      };

      // This should not throw but will log warnings
      expect(() => {
        new DataZoneL3Construct(stack, 'missing-stack-test', propsWithMissingStack);
      }).toThrow();
    });

    test('Should handle domain units with authorization policies', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const propsWithAuth: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            users: {
              testUser: { ssoId: 'test-sso' },
            },
            domainUnits: {
              'test-unit': {
                authorizationPolicies: {
                  'create-project-policy': {
                    policyType: 'CREATE_PROJECT',
                    principals: [{ userName: 'testUser' }],
                    includeChildDomainUnits: true,
                  },
                },
              },
            },
          },
        },
      };

      expect(() => {
        new DataZoneL3Construct(stack, 'auth-policies-test', propsWithAuth);
      }).not.toThrow();
    });

    test('Should create authorization construct', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const propsWithAuthConstruct: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
          },
        },
      };

      const construct = new DataZoneL3Construct(stack, 'auth-construct-test', propsWithAuthConstruct);
      expect(construct).toBeDefined();
    });

    test('Should throw error for unknown owner group', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const invalidProps: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            groups: {
              validGroup: { ssoId: 'test-group-sso' },
            },
            ownerGroups: ['unknownGroup'], // Group not in groups list
          },
        },
      };

      expect(() => {
        new DataZoneL3Construct(stack, 'unknown-owner-group-test', invalidProps);
      }).toThrow('Unknown owner group unknownGroup on domain test-domain');
    });

    test('Should handle authorization policy creation errors', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const propsWithBadAuth: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            users: {
              testUser: { ssoId: 'test-sso' },
            },
            domainUnits: {
              'test-unit': {
                authorizationPolicies: {
                  'override-owners-policy': {
                    policyType: 'OVERRIDE_DOMAIN_UNIT_OWNERS',
                    principals: [{ userName: 'nonExistentUser' }], // User that doesn't exist
                    includeChildDomainUnits: true,
                  },
                },
              },
            },
          },
        },
      };

      // This should throw an error due to nonExistentUser
      expect(() => {
        new DataZoneL3Construct(stack, 'bad-auth-test', propsWithBadAuth);
      }).toThrow('Authorization policies creation failed for domain unit');
    });

    test('Should handle nested domain units with authorization policies', () => {
      const testApp = new MdaaTestApp();
      const stack = testApp.testStack;

      const propsWithNestedAuth: DataZoneL3ConstructProps = {
        glueCatalogKmsKeyArn: 'test-key-arn',
        lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
        crossAccountStacks: {},
        roleHelper: new MdaaRoleHelper(stack, testApp.naming),
        naming: testApp.naming,
        dataZoneDomains: {
          'test-domain': {
            description: 'Test Domain',
            singleSignOnType: 'DISABLED',
            userAssignment: 'MANUAL',
            dataAdminRole: { name: 'test' },
            users: {
              testUser: { ssoId: 'test-sso' },
            },
            domainUnits: {
              'parent-unit': {
                authorizationPolicies: {
                  'create-project-policy': {
                    policyType: 'CREATE_PROJECT',
                    principals: [{ userName: 'testUser' }],
                    includeChildDomainUnits: true,
                  },
                },
                domainUnits: {
                  'child-unit': {
                    authorizationPolicies: {
                      'create-domain-unit-policy': {
                        policyType: 'CREATE_DOMAIN_UNIT',
                        principals: [{ userName: 'testUser' }],
                        includeChildDomainUnits: false,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      };

      expect(() => {
        new DataZoneL3Construct(stack, 'nested-auth-test', propsWithNestedAuth);
      }).not.toThrow();
    });
  });

  describe('Multiple DataZone Domains', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    // Both domains share the same admin role since the construct uses a fixed refId 'admin'
    const constructProps: DataZoneL3ConstructProps = {
      glueCatalogKmsKeyArn: 'test-key-arn',
      lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
      crossAccountStacks: {},
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      dataZoneDomains: {
        'domain-alpha': {
          description: 'First DataZone Domain',
          singleSignOnType: 'DISABLED',
          userAssignment: 'MANUAL',
          dataAdminRole: { name: 'shared-admin' },
          users: {
            alphaUser1: { ssoId: 'alpha-sso-1' },
            alphaUser2: { ssoId: 'alpha-sso-2' },
          },
          groups: {
            alphaGroup: { ssoId: 'alpha-group-sso' },
          },
          ownerUsers: ['alphaUser1'],
          ownerGroups: ['alphaGroup'],
          domainUnits: {
            'alpha-unit': {
              ownerUsers: ['alphaUser1'],
            },
          },
        },
        'domain-beta': {
          description: 'Second DataZone Domain',
          singleSignOnType: 'DISABLED',
          userAssignment: 'MANUAL',
          dataAdminRole: { name: 'shared-admin' },
          users: {
            betaUser1: { ssoId: 'beta-sso-1' },
          },
          ownerUsers: ['betaUser1'],
        },
      },
    };

    new DataZoneL3Construct(stack, 'teststack', constructProps);
    const template = Template.fromStack(testApp.testStack);

    test('Creates two DataZone Domains', () => {
      template.resourceCountIs('AWS::DataZone::Domain', 2);
    });

    test('Creates two KMS keys for the domains', () => {
      const kmsKeys = template.findResources('AWS::KMS::Key');
      expect(Object.keys(kmsKeys).length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('Multiple SageMaker Domains', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;

    const constructProps: DataZoneL3ConstructProps = {
      glueCatalogKmsKeyArn: 'test-key-arn',
      lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
      crossAccountStacks: {},
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      sageMakerDomains: {
        'sm-domain-alpha': {
          description: 'First SageMaker Domain',
          userAssignment: 'MANUAL',
          tooling: {
            vpcId: 'vpc-alpha',
            subnetIds: ['subnet-alpha-1', 'subnet-alpha-2'],
          },
          dataAdminRole: { name: 'shared-sm-admin' },
          users: {
            smUser1: { ssoId: 'sm-sso-1' },
            smUser2: { ssoId: 'sm-sso-2' },
          },
          groups: {
            smGroup1: { ssoId: 'sm-group-sso-1' },
          },
          ownerUsers: ['smUser1'],
          ownerGroups: ['smGroup1'],
          domainUnits: {
            'alpha-ml-unit': {
              ownerUsers: ['smUser1'],
              ownerGroups: ['smGroup1'],
            },
          },
        },
        'sm-domain-beta': {
          description: 'Second SageMaker Domain',
          userAssignment: 'MANUAL',
          tooling: {
            vpcId: 'vpc-beta',
            subnetIds: ['subnet-beta-1'],
          },
          dataAdminRole: { name: 'shared-sm-admin' },
          users: {
            smUser3: { ssoId: 'sm-sso-3' },
          },
          ownerUsers: ['smUser3'],
        },
      },
    };

    new DataZoneL3Construct(stack, 'teststack', constructProps);
    const template = Template.fromStack(testApp.testStack);

    test('Creates two SageMaker (DataZone) Domains', () => {
      template.resourceCountIs('AWS::DataZone::Domain', 2);
    });

    test('Creates two KMS keys for the SageMaker domains', () => {
      const kmsKeys = template.findResources('AWS::KMS::Key');
      expect(Object.keys(kmsKeys).length).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('DataZone domain CMK admin grants', () => {
  const buildTemplate = (dataAdminRole: { name?: string; id?: string; arn?: string }): Template => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    const props: DataZoneL3ConstructProps = {
      glueCatalogKmsKeyArn: 'test-key-arn',
      lakeformationManageAccessRole: { arn: 'arn:test-partition:iam::test-account:role/test-role' },
      crossAccountStacks: {},
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
      naming: testApp.naming,
      dataZoneDomains: {
        'test-domain': {
          description: 'Test Domain',
          singleSignOnType: 'DISABLED',
          userAssignment: 'MANUAL',
          dataAdminRole,
          users: { validUser: { ssoId: 'test-sso' } },
        },
      },
    };
    new DataZoneL3Construct(stack, 'cmk-admin-test', props);
    return Template.fromStack(stack);
  };

  test('a same-account data admin is granted key admin actions via the aws:userId condition', () => {
    // createDomainKmsKey passes the data admin as keyAdminRoles. Asserting only KmsKeyIdentifier
    // would leave the admin grant on the domain CMK unpinned.
    const template = buildTemplate({ id: 'test-admin-role-id' });
    template.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(['kms:Create*', 'kms:Put*', 'kms:ScheduleKeyDeletion']),
            Effect: 'Allow',
            Principal: { AWS: '*' },
            Condition: { StringLike: { 'aws:userId': ['test-admin-role-id:*'] } },
          }),
        ]),
      },
    });
  });

  test('a cross-account data admin is granted the delegable key admin actions by ARN principal', () => {
    // A same-account admin is scoped by aws:userId, which a principal in another account can never
    // satisfy, so the cross-account admin has to arrive as a direct ARN principal instead.
    const crossAccountArn = 'arn:test-partition:iam::999999999999:role/CrossAccountDzAdmin';
    const template = buildTemplate({ arn: crossAccountArn });
    template.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Principal: { AWS: crossAccountArn },
            Action: Match.arrayWith(['kms:CreateGrant', 'kms:DescribeKey']),
            Sid: Match.stringLikeRegexp('xacct-admin-stmt'),
          }),
        ]),
      },
    });
  });

  test('the cross-account admin yields no aws:userId conditioned admin statement', () => {
    const crossAccountArn = 'arn:test-partition:iam::999999999999:role/CrossAccountDzAdmin';
    const template = buildTemplate({ arn: crossAccountArn });
    const cmk = Object.entries(template.findResources('AWS::KMS::Key')).find(([id]) => id.includes('cmk'));
    expect(cmk).toBeDefined();
    const userIds = (
      cmk![1] as {
        Properties: { KeyPolicy: { Statement: { Condition?: { StringLike?: Record<string, string[]> } }[] } };
      }
    ).Properties.KeyPolicy.Statement.flatMap(stmt => stmt.Condition?.StringLike?.['aws:userId'] ?? []);
    expect(userIds).toHaveLength(0);
  });
});

interface KeyPolicyStatement {
  Sid?: string;
  Principal?: { Service?: string };
  Condition?: { ArnLike?: Record<string, string[]> };
}

describe('SageMaker Tooling key CloudWatchLogsEncryption statement', () => {
  let testApp: MdaaTestApp;
  let stack: Stack;
  let roleHelper: MdaaRoleHelper;

  beforeEach(() => {
    testApp = new MdaaTestApp();
    stack = testApp.testStack;
    roleHelper = new MdaaRoleHelper(stack, testApp.naming);
  });

  // An associated account in a Region other than the domain's (test-region).
  const ASSOCIATED_ACCOUNT = '987654321098';
  const ASSOCIATED_REGION = 'test-region-2';

  const expectedPrefixes = (region: string, account: string) =>
    ['datazone-*', 'airflow-*', '/aws/mwaa-serverless/*'].map(
      prefix => `arn:test-partition:logs:${region}:${account}:log-group:${prefix}`,
    );

  // Scoped to the Tooling key, so another key carrying the same Sid cannot change the count.
  const logsStatements = (template: Template): KeyPolicyStatement[] =>
    Object.entries(template.findResources('AWS::KMS::Key'))
      .filter(([logicalId]) => logicalId.toLowerCase().includes('toolingkms'))
      .flatMap(([, key]) => key.Properties.KeyPolicy.Statement as KeyPolicyStatement[])
      .filter(statement => statement.Sid === 'CloudWatchLogsEncryption');

  // The ARN patterns of a statement's condition, with a clear failure when it has none.
  const logGroupPatterns = (statement: KeyPolicyStatement): string[] => {
    const patterns = statement.Condition?.ArnLike?.['kms:EncryptionContext:aws:logs:arn'];
    expect(patterns).toBeDefined();
    return patterns as string[];
  };

  const toolingProps = {
    vpcId: 'test-vpc',
    subnetIds: ['subnet-id-1', 'subnet-id2'],
    provisioningRole: { arn: 'arn:test-partition:iam::123456789012:role/test-provisioning-role' },
  };

  test('primary Tooling key allows every SMUS log group prefix', () => {
    new DataZoneL3Construct(stack, 'test', {
      naming: testApp.naming,
      roleHelper,
      sageMakerDomains: {
        'test-domain': {
          description: 'Test',
          dataAdminRole: { arn: 'arn:test-partition:iam::123456789012:role/admin' },
          userAssignment: 'AUTOMATIC',
          tooling: toolingProps,
        },
      },
    });
    const statements = logsStatements(Template.fromStack(stack));
    expect(statements).toHaveLength(1);
    expect(statements[0].Principal).toEqual({ Service: 'logs.test-region.amazonaws.com' });
    expect(logGroupPatterns(statements[0])).toEqual(expectedPrefixes('test-region', 'test-account'));
  });

  test('associated account Tooling key in a different region names its own region principal', () => {
    const crossAccountStack = new Stack(testApp, 'cross-account-stack-logs', {
      env: { account: ASSOCIATED_ACCOUNT, region: ASSOCIATED_REGION },
    });
    new DataZoneL3Construct(stack, 'test', {
      naming: testApp.naming,
      roleHelper,
      crossAccountStacks: { [ASSOCIATED_ACCOUNT]: { [ASSOCIATED_REGION]: crossAccountStack } },
      sageMakerDomains: {
        'test-domain': {
          description: 'Test',
          dataAdminRole: { arn: 'arn:test-partition:iam::123456789012:role/admin' },
          userAssignment: 'AUTOMATIC',
          tooling: toolingProps,
          associatedAccounts: {
            acc1: {
              tooling: toolingProps,
              account: ASSOCIATED_ACCOUNT,
              region: ASSOCIATED_REGION,
              glueCatalogKmsKeyArn: `arn:test-partition:kms:${ASSOCIATED_REGION}:${ASSOCIATED_ACCOUNT}:key/test`,
            },
          },
        },
      },
    });
    const statements = logsStatements(Template.fromStack(crossAccountStack));
    expect(statements).toHaveLength(1);
    expect(statements[0].Principal).toEqual({ Service: `logs.${ASSOCIATED_REGION}.amazonaws.com` });
    expect(logGroupPatterns(statements[0])).toEqual(expectedPrefixes(ASSOCIATED_REGION, ASSOCIATED_ACCOUNT));
  });
});
