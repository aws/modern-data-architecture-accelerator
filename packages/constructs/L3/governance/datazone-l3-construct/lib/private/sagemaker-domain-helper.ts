/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaNagSuppressions } from '@aws-mdaa/construct';
import {
  AuthorizationPolicy,
  DataZoneDomainConstruct,
  DomainConfig,
  MdaaSageMakerCustomBlueprintConfigConstruct,
  MdaaSageMakerCustomBlueprintConfigConstructProps,
  MdaaSageMakerCustomBlueprintConstruct,
  MdaaSageMakerCustomBlueprintConstructProps,
  SageMakerDomainConfig,
} from '@aws-mdaa/datazone-constructs';
import { MdaaManagedPolicy, MdaaRole } from '@aws-mdaa/iam-constructs';
import { DECRYPT_ACTIONS, ENCRYPT_ACTIONS, MdaaKmsKey, USER_ACTIONS } from '@aws-mdaa/kms-constructs';
import { MdaaBucket } from '@aws-mdaa/s3-constructs';
import { Fn, Stack } from 'aws-cdk-lib';

import { CfnDomain, CfnEnvironmentBlueprintConfiguration, CfnOwner } from 'aws-cdk-lib/aws-datazone';
import { CfnSecurityPolicy } from 'aws-cdk-lib/aws-opensearchserverless';
import {
  ArnPrincipal,
  Conditions,
  Effect,
  IPrincipal,
  IRole,
  ManagedPolicy,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import { IKey } from 'aws-cdk-lib/aws-kms';
import { IBucket } from 'aws-cdk-lib/aws-s3';
import { CloudFormationTemplate } from 'aws-cdk-lib/aws-servicecatalog';
import { Construct } from 'constructs';
import {
  CustomBlueprintProps,
  EnabledBlueprintProps,
  SageMakerAssociatedAccountProps,
  SageMakerDomainProps,
  ToolingBlueprintProps,
} from '../datazone-l3-construct';
import { CommonDomainHelper, CommonDomainHelperProps } from './common-domain-helper';
import { resolveCrossAccountProvisioningRole } from '@aws-mdaa/datazone-constructs/lib/utils';

interface EnableBlueprintRoles {
  lakeformationManageAccessRole: IRole;
  blueprintProvisioningRole: IRole;
}

interface EnableBlueprintDomainInfo {
  domainName: string;
  domainConfig: DomainConfig;
}

interface EnableBlueprintTargetEnv {
  account: string;
  region?: string;
}

/**
 * Log group name prefixes that CloudWatch Logs may encrypt with the Tooling KMS key.
 * Add one entry per service, naming the service that creates the log groups.
 */
const TOOLING_KEY_LOG_GROUP_PREFIXES: readonly string[] = [
  // DataZone / SMUS managed log groups
  'datazone-*',
  // Amazon MWAA environments (airflow-<env>-<component>)
  'airflow-*',
  // SMUS serverless workflows (Amazon MWAA Serverless):
  // /aws/mwaa-serverless/<domainId>-<projectId>/<workflowName>
  '/aws/mwaa-serverless/*',
];

export class SageMakerDomainHelper extends CommonDomainHelper {
  constructor(props: CommonDomainHelperProps) {
    super(props);
  }

  public createSageMakerDomains(
    sageMakerDomainBuildProps: { [name: string]: SageMakerDomainProps },
    lakeformationManageAccessRole: IRole,
  ) {
    Object.entries(sageMakerDomainBuildProps).forEach(([domainName, domainProps]) => {
      this.createSageMakerDomain(domainName, domainProps, lakeformationManageAccessRole);
    });
  }

  private createSageMakerDomain(
    domainName: string,
    domainProps: SageMakerDomainProps,
    lakeformationManageAccessRole: IRole,
  ) {
    const scope = this.props.l3Construct;
    // Create KMS key and resolve admin role
    const { dataAdminRole, kmsKey } = this.createDomainInfrastructure(scope, domainName, domainProps);
    const executionRole = this.createExecutionRole(scope, domainName, kmsKey, 'V2');
    const serviceRole = this.createSageMakerServiceRole(scope, `service-${domainName}`);

    // Create DataZone domain construct with V2 settings
    const domainConstruct = new DataZoneDomainConstruct(scope, `${domainName}-domain`, {
      naming: this.props.naming,
      domainName: domainName,
      domainExecutionRole: executionRole,
      kmsKey: kmsKey,
      description: domainProps.description,
      singleSignOnType: 'IAM_IDC',
      userAssignment: domainProps.userAssignment,
      domainVersion: 'V2',
      serviceRole: serviceRole,
      dataAdminRole: Role.fromRoleArn(scope, `data-admin-role-${domainName}`, dataAdminRole.arn()),
    });

    const domain = domainConstruct.domain;
    const dataAdminUserProfile = domainConstruct.dataAdminUserProfile;

    // Create domain bucket as child of domain construct
    const domainBucket = new MdaaBucket(domain, 'domain-bucket', {
      naming: this.props.naming,
      encryptionKey: kmsKey,
      bucketName: domainName,
    });

    //Provide access to domain bucket for associated account blueprint provisioning roles
    const associatedAccountProvisioningRoles: IPrincipal[] = Object.values(
      domainProps.associatedAccounts || {},
    ).flatMap(accountProps => {
      return (accountProps.blueprintProvisioningRoles || []).map(roleRef => {
        const roleArn = resolveCrossAccountProvisioningRole(roleRef, accountProps.account, this.props.partition);
        return new ArnPrincipal(roleArn);
      });
    });
    if (associatedAccountProvisioningRoles.length > 0) {
      //This statement will allow blueprint provisioning roles in associated accounts to
      // read blueprint templates from the domain bucket
      const associatedAccountBucketPolicyStatement = new PolicyStatement({
        sid: 'AssociatedAccountDomainBucketRead',
        effect: Effect.ALLOW,
        resources: [domainBucket.arnForObjects('blueprints/') + '*'],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        principals: associatedAccountProvisioningRoles,
      });
      domainBucket.addToResourcePolicy(associatedAccountBucketPolicyStatement);
    }

    // Create KMS policies and bucket policy
    const policies = this.setupDomainAccessPolicies(scope, domainName, domainProps, kmsKey);
    const domainBucketUsagePolicy = this.createDomainBucketUsagePolicy(
      scope,
      domainName,
      policies.domainBucketUsagePolicyName,
      domainBucket,
    );
    policies.domainKmsUsagePolicy.attachToRole(serviceRole);
    policies.domainKmsAdminPolicy.attachToRole(serviceRole);
    policies.domainKmsUsagePolicy.attachToRole(executionRole);
    policies.domainKmsAdminPolicy.attachToRole(executionRole);
    policies.domainKmsUsagePolicy.attachToRole(lakeformationManageAccessRole);
    domainBucketUsagePolicy.attachToRole(executionRole);

    if (domainProps.blueprintProvisioningRoles) {
      const resolvedBpRoles = this.props.roleHelper
        .resolveRoleRefsWithOrdinals(domainProps.blueprintProvisioningRoles, 'bp-provisioning')
        .map(resolveRef => {
          return resolveRef.role(resolveRef.refId());
        });

      resolvedBpRoles.forEach(role => {
        policies.domainKmsUsagePolicy.attachToRole(role);
        policies.domainKmsAdminPolicy.attachToRole(role);
        domainBucketUsagePolicy.attachToRole(role);
      });

      this.createBaseBlueprintProvisioningPolicy(domain, 'bp-provisioning', resolvedBpRoles, this.props.account);
    }

    // Collect all CfnOwner resources to chain them sequentially and avoid
    // DataZone DynamoDB transaction collisions. The data admin root owner is
    // created inside DataZoneDomainConstruct, so it seeds the chain head.
    const allOwners: CfnOwner[] = [domainConstruct.dataAdminRootOwner];

    // Create user/group profiles, domain units, and authorization policies
    const associatedAccountCdkUserProfiles = this.createAccountAssociations(
      scope,
      domainName,
      domainProps,
      domain,
      'V2',
      allOwners,
    );
    const { createdDomainUnits } = this.setupDomainGovernance(scope, domainName, domainProps, domain, 'V2', {
      dataAdminUserProfile,
      associatedAccountCdkUserProfiles,
      ownersCollector: allOwners,
    });

    CommonDomainHelper.chainOwnersSequentially(allOwners);

    // Prepare domain config data and create SageMaker-specific resources
    const { domainUnitIds, glueCatalogArns } = this.prepareDomainConfigData(domain, createdDomainUnits, domainProps);
    // Create custom blueprints before domain config
    const blueprintIds = this.createCustomBlueprints(
      domainProps,
      domain,
      domainBucket,
      domain.attrId,
      policies.domainKmsUsagePolicy.managedPolicyName,
      domainBucketUsagePolicy.managedPolicyName,
      kmsKey.keyArn,
    );

    const domainConfig = this.createSageMakerResources(
      scope,
      domainName,
      domainProps,
      {
        domain,
        kmsKey,
        lakeformationManageAccessRole,
        domainBucket,
      },
      {
        domainUnitIds,
        blueprintIds,
        glueCatalogKmsKeyArns: policies.glueCatalogKmsKeyArns,
        glueCatalogArns,
      },
      {
        domainKmsUsagePolicy: policies.domainKmsUsagePolicy,
        domainKmsAdminPolicy: policies.domainKmsAdminPolicy,
        domainBucketUsagePolicy,
      },
    );

    // Setup cross-account sharing with second stage stack for user profiles
    if (domainProps.associatedAccounts) {
      const secondStageStack = this.props.l3Construct.getChildStack(
        'user-profile-stack',
        this.props.naming.stackName('user-profiles'),
      );
      const secondStageStackDomainConfig = new DomainConfig(secondStageStack, `domain-config-${domainName}`, {
        ssmParamBase: domainConfig.ssmParamBase,
        naming: this.props.naming.withSuffix('user-profiles'),
      });

      this.setupCrossAccountResources(domainName, domainProps, {
        domain,
        domainConfig,
        policyNames: {
          kmsUsagePolicyName: policies.domainKmsUsagePolicyName,
          kmsAdminPolicyName: policies.domainKmsAdminPolicyName,
          bucket: policies.domainBucketUsagePolicyName,
        },
        keyAccessAccounts: policies.keyAccessAccounts,
        createAssociatedAccountResources: (domainName, accountName, accountProps, resourceConfig) => {
          this.createSageMakerAssociatedAccountStackResources(
            domainName,
            domainProps,
            {
              accountName,
              accountProps: accountProps as SageMakerAssociatedAccountProps,
              secondStageStack,
              secondStageStackDomainConfig,
            },
            resourceConfig,
          );
        },
      });
    }
  }

  private createBaseBlueprintProvisioningPolicy(scope: Construct, id: string, bpRoles: IRole[], account: string) {
    const policy = new MdaaManagedPolicy(scope, id, {
      managedPolicyName: 'bp-provisioning',
      naming: this.props.naming,
      roles: bpRoles,
    });

    // CloudFormation template validation
    policy.addStatements(
      new PolicyStatement({
        sid: 'CfnValidate',
        effect: Effect.ALLOW,
        actions: ['cloudformation:ValidateTemplate'],
        resources: ['*'],
      }),
    );

    // CloudFormation stack creation for DataZone projects
    policy.addStatements(
      new PolicyStatement({
        sid: 'CfnCreate',
        effect: Effect.ALLOW,
        actions: ['cloudformation:CreateStack', 'cloudformation:TagResource'],
        resources: [`arn:${this.props.partition}:cloudformation:${this.props.region}:${account}:stack/DataZone*`],
        conditions: {
          StringEquals: {
            'aws:ResourceAccount': '${aws:PrincipalAccount}',
          },
          Null: {
            'aws:ResourceTag/AmazonDataZoneProject': 'false',
            'aws:TagKeys': 'false',
          },
          'ForAllValues:StringLike': {
            'aws:TagKeys': ['AmazonDataZone*'],
          },
        },
      }),
    );

    // CloudFormation stack management
    policy.addStatements(
      new PolicyStatement({
        sid: 'CfnMng',
        effect: Effect.ALLOW,
        actions: [
          'cloudformation:DescribeStacks',
          'cloudformation:DescribeStackEvents',
          'cloudformation:UpdateStack',
          'cloudformation:GetTemplate',
        ],
        resources: [`arn:${this.props.partition}:cloudformation:${this.props.region}:${account}:stack/DataZone*`],
        conditions: {
          StringEquals: {
            'aws:ResourceAccount': '${aws:PrincipalAccount}',
          },
          Null: {
            'aws:ResourceTag/AmazonDataZoneProject': 'false',
          },
        },
      }),
    );

    // CloudFormation stack deletion
    policy.addStatements(
      new PolicyStatement({
        sid: 'CfnDelete',
        effect: Effect.ALLOW,
        actions: ['cloudformation:DeleteStack', 'cloudformation:DescribeStacks'],
        resources: [`arn:${this.props.partition}:cloudformation:${this.props.region}:${account}:stack/DataZone*`],
        conditions: {
          StringEquals: {
            'aws:ResourceAccount': '${aws:PrincipalAccount}',
          },
        },
      }),
    );

    // Add CDK-NAG suppressions
    MdaaNagSuppressions.addCodeResourceSuppressions(
      policy,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'ValidateTemplate action does not support resource-level permissions. Stack name wildcards required for DataZone project provisioning.',
        },
      ],
      true,
    );

    return policy;
  }

  public createSageMakerServiceRole(scope: Construct, roleName: string): IRole {
    const serviceRoleConditions: Conditions = {
      StringEquals: {
        'aws:SourceAccount': this.props.account,
      },
    };

    const serviceRole = new MdaaRole(scope, roleName, {
      naming: this.props.naming,
      roleName: roleName,
      assumedBy: new ServicePrincipal('datazone.amazonaws.com').withConditions(serviceRoleConditions),
    });

    return serviceRole;
  }

  private createSageMakerResources(
    scope: Construct,
    domainName: string,
    domainProps: SageMakerDomainProps,
    domainResources: {
      domain: CfnDomain;
      kmsKey: IKey;
      lakeformationManageAccessRole: IRole;
      domainBucket: IBucket;
    },
    domainData: {
      domainUnitIds: { [name: string]: string };
      blueprintIds: { [name: string]: string };
      glueCatalogKmsKeyArns: string[];
      glueCatalogArns: string[];
    },
    policies: {
      domainKmsUsagePolicy: MdaaManagedPolicy;
      domainKmsAdminPolicy: MdaaManagedPolicy;
      domainBucketUsagePolicy: MdaaManagedPolicy;
    },
  ): DomainConfig {
    // Create a default provisioning role
    const domainDefaultBlueprintProvisioningRole = this.createProvisioningRole(
      domainResources.domain,
      this.props.account,
      domainName,
    );
    domainDefaultBlueprintProvisioningRole.addManagedPolicy(policies.domainKmsUsagePolicy);
    domainDefaultBlueprintProvisioningRole.addManagedPolicy(policies.domainBucketUsagePolicy);

    const toolingProvisioningRole = domainProps.tooling.provisioningRole
      ? this.props.roleHelper
          .resolveRoleRefWithRefId(domainProps.tooling.provisioningRole, 'tooling-provisioning-role')
          .role('tooling-provisioning-role')
      : domainDefaultBlueprintProvisioningRole;

    const toolingResourceParams = this.createToolingResources(
      domainResources.domain,
      domainName,
      this.props.account,
      this.props.region,
      domainProps.tooling,
      policies.domainKmsUsagePolicy,
      policies.domainKmsAdminPolicy,
    );
    // DataZone auto-creates a bedrock-ide AOSS encryption policy at domain setup time
    // with a broken resource pattern that never matches actual collection names.
    // Pre-create it here with the tooling CMK. The cross-account path pre-creates the
    // equivalent policy in each associated account (see
    // createSageMakerAssociatedAccountStackResources).
    this.createBedrockIdeAossEncryptionPolicy(
      domainResources.domain,
      domainName,
      domainResources.domain.attrId,
      toolingResourceParams.KmsKeyArn,
    );
    const toolingParams = { ...domainProps.tooling?.parameterValues, ...toolingResourceParams };

    // Map authorized domain units for tooling blueprint
    const toolingAuthorizedDomainUnitIds = Object.fromEntries(
      (domainProps.tooling?.authorizedDomainUnits ?? ['/root'])
        .map(unit => (unit.startsWith('/') ? unit : `/${unit}`))
        .map(unit => [unit, domainData.domainUnitIds[unit]]),
    );

    // Enable Tooling and DataLake blueprints (required for SageMaker)
    this.createManagedBlueprintConfiguration(domainResources.domain, {
      account: this.props.account,
      region: this.props.region,
      domainName,
      domainId: domainResources.domain.attrId,
      blueprintName: 'Tooling',
      lakeformationManageAccessRole: domainResources.lakeformationManageAccessRole,
      regionalParameters: this.createBlueprintRegionalParams({ parameterValues: toolingParams }, this.props.region),
      authorizedDomainUnits: toolingAuthorizedDomainUnitIds,
      provisioningRole: toolingProvisioningRole,
      domainVersion: 'V2',
    });

    this.createManagedBlueprintConfiguration(domainResources.domain, {
      account: this.props.account,
      region: this.props.region,
      domainName,
      domainId: domainResources.domain.attrId,
      blueprintName: 'DataLake',
      lakeformationManageAccessRole: domainResources.lakeformationManageAccessRole,
      authorizedDomainUnits: toolingAuthorizedDomainUnitIds,
      provisioningRole: toolingProvisioningRole,
      domainVersion: 'V2',
    });

    // Create custom resource role and user profile. Only SageMaker (V2) domains create the
    // associated-account custom-resource role replica a form-type bridge role would trust
    // (see createSageMakerAssociatedAccountStackResources), so only this path passes
    // formTypeBridgeAccountIds.
    const { roleName, formTypeBridgeRoleNameBase } = this.createCustomResourceRoleAndProfile(
      domainResources.domain,
      domainName,
      domainResources.domain,
      policies.domainKmsUsagePolicy,
      domainProps,
      Array.from(
        new Set(
          Object.values(domainProps.associatedAccounts ?? {})
            .filter(account => account.createFormTypeBridge)
            .map(account => account.account),
        ),
      ),
    );

    // Create and return domain configuration
    const domainConfig = this.createDomainConfig(
      scope,
      domainName,
      {
        domain: domainResources.domain,
        domainVersion: 'V2',
        kmsKey: domainResources.kmsKey,
        domainBucket: domainResources.domainBucket,
      },
      domainData,
      policies,
      roleName,
      formTypeBridgeRoleNameBase,
    );

    if (domainProps.enabledManagedBlueprints) {
      // Enable managed blueprints using the helper method
      this.enableManagedBlueprints(
        domainProps.enabledManagedBlueprints,
        domainResources.domain,
        { account: this.props.account, region: this.props.region },
        { domainName, domainConfig },
        {
          lakeformationManageAccessRole: domainResources.lakeformationManageAccessRole,
          blueprintProvisioningRole: domainDefaultBlueprintProvisioningRole,
        },
      );
    }

    if (domainProps.customBlueprints) {
      this.enableCustomBlueprints(
        domainResources.domain,
        domainProps.customBlueprints,
        domainDefaultBlueprintProvisioningRole,
        domainConfig,
      );
    }

    return domainConfig;
  }

  private createCustomBlueprints(
    domainProps: SageMakerDomainProps,
    domain: CfnDomain,
    domainBucket: IBucket,
    domainId: string,
    domainKmsUsagePolicyName: string,
    domainBucketUsagePolicyName: string,
    domainKmsKeyArn: string,
  ): { [key: string]: string } {
    return Object.fromEntries(
      Object.entries(domainProps.customBlueprints ?? {}).map(([blueprintName, customBlueprintProps]) => {
        if (blueprintName.toLowerCase() === 'tooling') {
          throw new Error("Tooling blueprint must be configured under 'tooling'");
        }

        const templateUrl = this.resolveTemplateUrl(domain, customBlueprintProps);

        // Create the blueprint
        const blueprintProps: MdaaSageMakerCustomBlueprintConstructProps = {
          domainId: domainId,
          domainKmsUsagePolicyName: domainKmsUsagePolicyName,
          domainBucketUsagePolicyName: domainBucketUsagePolicyName,
          blueprintName: blueprintName,
          templateUrl: templateUrl,
          domainBucket: domainBucket,
          naming: this.props.naming,
          parameters: customBlueprintProps.parameters,
          region: this.props.region,
          account: this.props.account,
          domainKmsKeyArn: domainKmsKeyArn,
        };
        const blueprint = new MdaaSageMakerCustomBlueprintConstruct(
          domain,
          `${blueprintName}-custom-blueprint`,
          blueprintProps,
        );

        return [blueprintName, blueprint.blueprintId];
      }),
    );
  }

  private enableCustomBlueprints(
    scope: Construct,
    enabledCustomBlueprints: { [name: string]: CustomBlueprintProps },
    domainDefaultBlueprintProvisioningRole: IRole,
    domainConfig: DomainConfig,
  ) {
    Object.entries(enabledCustomBlueprints ?? {}).forEach(([enabledBlueprintName, enabledBlueprintProps]) => {
      const blueprintId = domainConfig.getBlueprintId(enabledBlueprintName);
      if (!blueprintId) {
        return;
      }

      // Create provisioning role
      const provisioningRole = enabledBlueprintProps.provisioningRole
        ? this.props.roleHelper
            .resolveRoleRefWithRefId(
              enabledBlueprintProps.provisioningRole,
              `${enabledBlueprintName}-provisioning-role`,
            )
            .role(`${enabledBlueprintName}-provisioning-role`)
        : domainDefaultBlueprintProvisioningRole;

      const authorizedDomainUnits = Object.fromEntries(
        (enabledBlueprintProps.authorizedDomainUnits ?? ['/root'])
          .map(unit => (unit.startsWith('/') ? unit : `/${unit}`))
          .map(unit => [unit, domainConfig.getDomainUnitId(unit)]),
      );

      // Create the blueprint configuration
      const blueprintConfigProps: MdaaSageMakerCustomBlueprintConfigConstructProps = {
        domainConfig: domainConfig,
        blueprintIdentifier: blueprintId,
        provisioningRoleArn: provisioningRole.roleArn,
        enabledRegions: [this.props.region],
        region: this.props.region,
        naming: this.props.naming,
        authorizedDomainUnits,
        account: this.props.account,
      };

      new MdaaSageMakerCustomBlueprintConfigConstruct(
        scope,
        `${enabledBlueprintName}-custom-blueprint-config`,
        blueprintConfigProps,
      );
    });
  }

  private resolveTemplateUrl(scope: Construct, customBlueprintProps: CustomBlueprintProps): string {
    if (customBlueprintProps.path) {
      const template = CloudFormationTemplate.fromAsset(customBlueprintProps.path);
      return template.bind(Stack.of(scope)).httpUrl;
    } else if (customBlueprintProps.url) {
      const template = CloudFormationTemplate.fromUrl(customBlueprintProps.url);
      return template.bind(Stack.of(scope)).httpUrl;
    }
    throw new Error('Exactly one of path or url must be specified');
  }

  private createProvisioningRole(scope: Construct, account: string, domainName: string): IRole {
    const provisioningRoleCondition: Conditions = {
      StringEquals: {
        'aws:SourceAccount': account,
      },
      'ForAllValues:StringLike': {
        'aws:TagKeys': 'datazone*',
      },
    };

    const provisioningRole = new MdaaRole(scope, `${domainName}-provisioning-role`, {
      naming: this.props.naming,
      roleName: `${domainName}-provisioning-role`,
      assumedBy: new ServicePrincipal('datazone.amazonaws.com').withConditions(provisioningRoleCondition),
      managedPolicies: [
        MdaaManagedPolicy.fromAwsManagedPolicyName('service-role/SageMakerStudioProjectProvisioningRolePolicy'),
      ],
    });

    provisioningRole.assumeRolePolicy?.addStatements(
      new PolicyStatement({
        actions: ['sts:TagSession'],
        principals: [new ServicePrincipal('datazone.amazonaws.com').withConditions(provisioningRoleCondition)],
      }),
    );

    MdaaNagSuppressions.addCodeResourceSuppressions(
      provisioningRole,
      [
        {
          id: 'AwsSolutions-IAM4',
          reason: 'DataZone provisioning role requires AWS managed policy for SageMaker provisioning',
        },
        {
          id: 'AwsSolutions-IAM5',
          reason: 'EC2, LakeFormation, and KMS actions require wildcard resources for environment provisioning',
        },
        {
          id: 'NIST.800.53.R5-IAMNoInlinePolicy',
          reason: 'Permission to use Key for DataZone. No other role requires this.',
        },
        {
          id: 'HIPAA.Security-IAMNoInlinePolicy',
          reason: 'Permission to use Key for DataZone. No other role requires this.',
        },
        {
          id: 'PCI.DSS.321-IAMNoInlinePolicy',
          reason: 'Permission to use Key for DataZone. No other role requires this.',
        },
      ],
      true,
    );

    return provisioningRole;
  }

  private createBlueprintRegionalParams(
    blueprintProps: EnabledBlueprintProps,
    regionName: string,
    forcedParams?: { [paramName: string]: string },
  ): CfnEnvironmentBlueprintConfiguration.RegionalParameterProperty[] {
    return [
      {
        region: regionName,
        parameters: { ...blueprintProps.parameterValues, ...forcedParams },
      },
    ];
  }

  private createToolingResources(
    scope: Construct,
    domainName: string,
    account: string,
    region: string,
    toolingProps: ToolingBlueprintProps,
    domainKmsUsagePolicy: ManagedPolicy,
    domainKmsAdminPolicy: ManagedPolicy,
  ): { [paramName: string]: string } {
    const kmsKey = new MdaaKmsKey(scope, `${domainName}-tooling-kms`, {
      naming: this.props.naming,
      alias: `${domainName}-tooling`,
      description: `DataZone Tooling KMS Key for ${domainName} on ${region}`,
    });

    domainKmsUsagePolicy.addStatements(
      new PolicyStatement({
        actions: [...USER_ACTIONS, 'kms:DescribeKey'],
        resources: [kmsKey.keyArn],
      }),
    );

    domainKmsAdminPolicy.addStatements(
      new PolicyStatement({
        sid: 'ToolingKmsCreateGrant',
        effect: Effect.ALLOW,
        resources: [kmsKey.keyArn],
        actions: ['kms:CreateGrant'],
        conditions: {
          StringLike: {
            'kms:CallerAccount': account,
          },
        },
      }),
    );

    const cloudwatchStatement = new PolicyStatement({
      sid: 'CloudWatchLogsEncryption',
      effect: Effect.ALLOW,
      actions: [...DECRYPT_ACTIONS, ...ENCRYPT_ACTIONS],
      principals: [new ServicePrincipal(`logs.${region}.amazonaws.com`)],
      resources: ['*'],
      conditions: {
        // ArnLike and ArnEquals both support wildcards and evaluate identically; ArnLike matches
        // AllowMwaaLogEncryption in dataops-mwaa-l3-construct. The principal must be in the key's region.
        ArnLike: {
          'kms:EncryptionContext:aws:logs:arn': TOOLING_KEY_LOG_GROUP_PREFIXES.map(
            prefix => `arn:${this.props.partition}:logs:${region}:${account}:log-group:${prefix}`,
          ),
        },
      },
    });
    kmsKey.addToResourcePolicy(cloudwatchStatement);

    const toolingBucket = new MdaaBucket(scope, `${domainName}-tooling-bucket`, {
      naming: this.props.naming,
      bucketName: `${domainName}-${region}-${account}-tooling`,
      encryptionKey: kmsKey,
      createParams: false,
      createOutputs: false,
    });

    const forcedParams = {
      KmsKeyArn: kmsKey.keyArn,
      S3Location: toolingBucket.s3UrlForObject(),
      Subnets: toolingProps.subnetIds.join(','),
      VpcId: toolingProps.vpcId,
    };
    return forcedParams;
  }

  /**
   * Pre-creates the DataZone Bedrock IDE AOSS encryption security policy with a
   * broad `collection/bedrock-ide-*` pattern and the tooling CMK. DataZone would
   * otherwise auto-create this policy with a broken resource pattern that never
   * matches actual collection names, leaving the collection without a working
   * CMK-backed encryption policy. Enforced unconditionally on the primary-account
   * path and on the cross-account path (once per associated account, using that
   * account's tooling CMK) so Bedrock IDE collections are always covered by a
   * customer-managed encryption policy regardless of where the environment is
   * provisioned.
   */
  private createBedrockIdeAossEncryptionPolicy(
    scope: Construct,
    domainName: string,
    domainId: string,
    kmsKeyArn: string,
  ): CfnSecurityPolicy {
    // DataZone domain IDs are always prefixed with the fixed `dzd-` literal
    // (e.g. `dzd-abcd1234efgh`); see the domainId field in
    // https://docs.aws.amazon.com/datazone/latest/APIReference/API_GetDomain.html.
    // DataZone derives the auto-created encryption policy name from the portion
    // after that prefix, so we split on `dzd-` and take the suffix to reproduce
    // the exact same policy name (`bedrock-ide-<domainIdSuffix>`) it would use.
    const domainIdSuffix = Fn.select(1, Fn.split('dzd-', domainId));
    return new CfnSecurityPolicy(scope, `${domainName}-bedrock-ide-aoss-encryption`, {
      name: Fn.join('', ['bedrock-ide-', domainIdSuffix]),
      type: 'encryption',
      policy: Stack.of(scope).toJsonString({
        Rules: [{ Resource: ['collection/bedrock-ide-*'], ResourceType: 'collection' }],
        AWSOwnedKey: false,
        KmsARN: kmsKeyArn,
      }),
    });
  }

  private createSageMakerAssociatedAccountStackResources(
    domainName: string,
    domainProps: SageMakerDomainProps,
    associatedAccountConfig: {
      accountName: string;
      accountProps: SageMakerAssociatedAccountProps;
      secondStageStack: Stack;
      secondStageStackDomainConfig: DomainConfig;
    },
    resourceConfig: {
      domainConfig: DomainConfig;
      kmsUsagePolicyName: string;
      kmsAdminPolicyName: string;
      bucketPolicy: string;
      keyAccounts: string[];
    },
  ) {
    const accountName = associatedAccountConfig.accountName;
    const accountProps = associatedAccountConfig.accountProps;
    const secondStageStack = associatedAccountConfig.secondStageStack;
    const region = accountProps.region || this.props.region;
    const crossAccountStack = this.props.l3Construct.getCrossAccountStack(accountProps.account, region);
    if (!crossAccountStack) {
      throw new Error(
        `Cross account stack not defined for associated account ${accountName}/${accountProps.account} on domain ${domainName}. Cross account association will not work.`,
      );
    }
    secondStageStack.addStackDependency(crossAccountStack);

    // Parse domain config from SSM parameters in cross-account
    const crossAccountDomainConfig = this.parseCrossAccountDomainConfig(
      crossAccountStack,
      domainName,
      region,
      resourceConfig.domainConfig.ssmParamBase,
    );

    // Create bucket and KMS usage policies in cross-account
    const { domainBucketUsagePolicy, domainKmsUsagePolicy, domainKmsAdminPolicy } = this.createCrossAccountPolicies(
      crossAccountStack,
      domainName,
      accountProps.account,
      region,
      {
        kmsUsage: resourceConfig.kmsUsagePolicyName,
        kmsAdmin: resourceConfig.kmsAdminPolicyName,
        bucket: resourceConfig.bucketPolicy,
      },
      resourceConfig.keyAccounts,
      crossAccountDomainConfig,
    );

    // Resolve or import LakeFormation manage access role
    const lakeformationManageAccessRole = this.resolveLakeFormationRole(
      crossAccountStack,
      domainName,
      accountProps.lakeformationManageAccessRoleArn,
    );
    lakeformationManageAccessRole.addManagedPolicy(domainKmsUsagePolicy);

    // Created default provisioning role for this account
    const accountDefaultBlueprintProvisioningRole = this.createProvisioningRole(
      crossAccountStack,
      this.props.account,
      domainName,
    );

    domainKmsUsagePolicy.attachToRole(accountDefaultBlueprintProvisioningRole);
    domainKmsAdminPolicy.attachToRole(accountDefaultBlueprintProvisioningRole);
    domainBucketUsagePolicy.attachToRole(accountDefaultBlueprintProvisioningRole);

    const bpRoles = accountProps.blueprintProvisioningRoles?.map(roleRef => {
      const roleArn = resolveCrossAccountProvisioningRole(roleRef, accountProps.account, this.props.partition);
      return Role.fromRoleArn(crossAccountStack, `${domainName}-${roleRef.name || roleRef.arn}`, roleArn);
    });

    bpRoles?.forEach(role => {
      domainKmsUsagePolicy.attachToRole(role);
      domainKmsAdminPolicy.attachToRole(role);
      domainBucketUsagePolicy.attachToRole(role);
    });
    if (bpRoles) {
      this.createBaseBlueprintProvisioningPolicy(
        crossAccountStack,
        `bp-provisioning-${domainName}`,
        bpRoles,
        accountProps.account,
      );
    }

    const toolingProvisioningRole = accountProps.tooling.provisioningRole
      ? Role.fromRoleArn(
          crossAccountStack,
          `${domainName}-tooling-provisioning-role`,
          resolveCrossAccountProvisioningRole(
            accountProps.tooling.provisioningRole,
            accountProps.account,
            this.props.partition,
          ),
        )
      : accountDefaultBlueprintProvisioningRole;

    // Create custom resource role and user profile in cross-account. When this account opted
    // in via createFormTypeBridge, also grant it sts:AssumeRole on its own narrowly-scoped
    // form-type bridge role in the domain-owning (enterprise) account -- the matching trust
    // statement is created in createFormTypeBridgeRoles, trusting only this account's replica,
    // not the general custom-resource role. See MdaaDatazoneFormTypeProps.assumeRoleArn
    // (datazone-constructs) for why this cross-account hop exists. Accounts that didn't opt in
    // get neither the grant here nor the bridge role itself (createFormTypeBridgeRoles skips
    // them), so resolveFormTypeBridgeRoleNameBase() is only called -- and only needs the
    // backing SSM param to exist -- when at least one account actually needs it.
    const customResourceRole = this.createCustomResourceRole(
      crossAccountStack,
      domainName,
      resourceConfig.domainConfig.customResourceRoleName,
      accountProps.account,
      [domainKmsUsagePolicy.managedPolicyArn],
      accountProps.createFormTypeBridge
        ? {
            // Safe: createDomainConfig only returns a SageMakerDomainConfig (rather than a
            // plain DomainConfig) when it was given a formTypeBridgeRoleNameBase, which in
            // turn only happens when at least one associated account has createFormTypeBridge
            // set -- the exact condition gating this branch.
            assumableRoleArns: [
              `arn:${this.props.partition}:iam::${this.props.account}:role/${SageMakerDomainConfig.formTypeBridgeRoleName(
                (resourceConfig.domainConfig as SageMakerDomainConfig).resolveFormTypeBridgeRoleNameBase(),
                accountProps.account,
              )}`,
            ],
          }
        : undefined,
    );

    domainKmsUsagePolicy.attachToRole(customResourceRole);

    const customResourceUserProfile = this.createAdoptableIamRoleUserProfile(
      associatedAccountConfig.secondStageStack,
      `custom-resource-user-profil-${accountProps.account}`,
      associatedAccountConfig.secondStageStackDomainConfig.domainId,
      `arn:${this.props.partition}:iam::${accountProps.account}:role/${resourceConfig.domainConfig.customResourceRoleName}`,
      [],
      // Second-stage 'user-profiles' stack naming so the custom-resource handler/role/provider
      // names don't collide with the primary domain stack's.
      this.props.naming.withSuffix('user-profiles'),
    );

    const authorizonPolicy: AuthorizationPolicy = {
      policyType: 'ADD_TO_PROJECT_MEMBER_POOL',
      principals: [{ userIdentifier: { name: 'custom-resource-user', identifier: customResourceUserProfile.attrId } }],
      includeChildDomainUnits: true,
    };

    this.createAuthorizationPolicies(
      `custom-resource-role-auth-${accountProps.account}`,
      associatedAccountConfig.secondStageStack,
      associatedAccountConfig.secondStageStackDomainConfig.domainId,
      associatedAccountConfig.secondStageStackDomainConfig.getDomainUnitId('/root'),
      { 'custom-resource-role-auth': authorizonPolicy },
      domainProps,
    );

    // Map authorized domain units for tooling
    const toolingAuthorizedDomainUnitIds = Object.fromEntries(
      (domainProps.tooling?.authorizedDomainUnits ?? ['/root'])
        .map(unit => (unit.startsWith('/') ? unit : `/${unit}`))
        .map(unit => [unit, crossAccountDomainConfig.getDomainUnitId(unit)]),
    );

    const crossAccountToolingResourceParams = this.createToolingResources(
      crossAccountStack,
      domainName,
      accountProps.account,
      region,
      accountProps.tooling,
      domainKmsUsagePolicy,
      domainKmsAdminPolicy,
    );

    // DataZone auto-creates a bedrock-ide AOSS encryption policy at domain setup time
    // with a broken resource pattern that never matches actual collection names.
    // Pre-create it here (cross-account path) with the associated account's tooling CMK,
    // mirroring the primary-account path, so AmazonBedrockKnowledgeBase environments
    // provisioned in associated accounts also get a working CMK-backed encryption policy.
    this.createBedrockIdeAossEncryptionPolicy(
      crossAccountStack,
      domainName,
      crossAccountDomainConfig.domainId,
      crossAccountToolingResourceParams.KmsKeyArn,
    );

    // Enable Tooling blueprint in cross-account
    this.createManagedBlueprintConfiguration(crossAccountStack, {
      account: accountProps.account,
      region: accountProps.region ?? this.props.region,
      domainName,
      domainId: crossAccountDomainConfig.domainId,
      blueprintName: 'Tooling',
      lakeformationManageAccessRole,
      regionalParameters: this.createBlueprintRegionalParams(
        accountProps.tooling,
        accountProps.region ?? this.props.region,
        crossAccountToolingResourceParams,
      ),
      authorizedDomainUnits: toolingAuthorizedDomainUnitIds,
      provisioningRole: toolingProvisioningRole,
      domainVersion: 'V2',
    });

    // Enable DataLake blueprint in cross-account
    this.createManagedBlueprintConfiguration(crossAccountStack, {
      account: accountProps.account,
      region: accountProps.region ?? this.props.region,
      domainName,
      domainId: crossAccountDomainConfig.domainId,
      blueprintName: 'DataLake',
      lakeformationManageAccessRole,
      authorizedDomainUnits: toolingAuthorizedDomainUnitIds,
      provisioningRole: toolingProvisioningRole,
      domainVersion: 'V2',
    });

    if (accountProps.enabledManagedBlueprints) {
      // Enable additional managed blueprints in cross-account
      this.enableManagedBlueprints(
        accountProps.enabledManagedBlueprints,
        crossAccountStack,
        { account: accountProps.account, region: accountProps.region },
        { domainName, domainConfig: crossAccountDomainConfig },
        {
          lakeformationManageAccessRole,
          blueprintProvisioningRole: accountDefaultBlueprintProvisioningRole,
        },
      );
    }

    if (accountProps.enabledCustomBlueprints) {
      this.enableCustomBlueprints(
        crossAccountStack,
        accountProps.enabledCustomBlueprints,
        accountDefaultBlueprintProvisioningRole,
        crossAccountDomainConfig,
      );
    }
  }

  private enableManagedBlueprints(
    enabledManagedBlueprints: { [name: string]: EnabledBlueprintProps },
    scope: Construct,
    targetEnv: EnableBlueprintTargetEnv,
    domainInfo: EnableBlueprintDomainInfo,
    roles: EnableBlueprintRoles,
  ) {
    // Validate that Tooling and DataLake are not in enabledManagedBlueprints
    if ('Tooling' in enabledManagedBlueprints) {
      throw new Error(
        'Tooling blueprint is automatically enabled and should not be included in enabledManagedBlueprints',
      );
    }
    if ('DataLake' in enabledManagedBlueprints) {
      throw new Error(
        'DataLake blueprint is automatically enabled and should not be included in enabledManagedBlueprints',
      );
    }

    Object.entries(enabledManagedBlueprints).forEach(([blueprintName, blueprintProps]) => {
      const authorizedDomainUnits = Object.fromEntries(
        (blueprintProps.authorizedDomainUnits ?? ['/root'])
          .map(unit => (unit.startsWith('/') ? unit : `/${unit}`))
          .map(unit => [unit, domainInfo.domainConfig.getDomainUnitId(unit)]),
      );

      const provisioningRole = blueprintProps.provisioningRole
        ? Role.fromRoleArn(
            scope,
            `${domainInfo.domainName}-${blueprintName}-provisioning-role`,
            resolveCrossAccountProvisioningRole(
              blueprintProps.provisioningRole,
              targetEnv.account,
              this.props.partition,
            ),
          )
        : roles.blueprintProvisioningRole;

      this.createManagedBlueprintConfiguration(scope, {
        account: targetEnv.account,
        region: targetEnv.region ?? this.props.region,
        domainName: domainInfo.domainName,
        domainId: domainInfo.domainConfig.domainId,
        blueprintName,
        lakeformationManageAccessRole: roles.lakeformationManageAccessRole,
        regionalParameters: this.createBlueprintRegionalParams(blueprintProps, targetEnv.region ?? this.props.region),
        authorizedDomainUnits,
        provisioningRole,
        domainVersion: 'V2',
      });
    });
  }
}
