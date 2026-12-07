/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAppConfigParser, MdaaAppConfigParserProps, MdaaBaseConfigContents } from '@aws-mdaa/app';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { Schema } from 'ajv';
import { Stack } from 'aws-cdk-lib';
import * as configSchema from './config-schema.json';
import { IdentityCenterConfig, S3TablesIntegrationConfig } from '@aws-mdaa/lakeformation-settings-l3-construct';

export interface LakeFormationSettingsConfigContents extends MdaaBaseConfigContents {
  /**
   * Lake Formation cross-account sharing version. Controls which cross-account
   * sharing features are available for data mesh and multi-account architectures.
   *
   * Use cases: Cross-account data sharing version pinning; Data mesh compatibility
   *
   * AWS: Lake Formation cross-account sharing version setting
   *
   * Validation: Optional; string; defaults to latest version if omitted
   */
  readonly crossAccountVersion?: string;
  /**
   * Roles granted full Lake Formation administrator access including permission
   * management, data access policies, and governance configuration.
   * Deploy this module once per account.
   *
   * Use cases: Data lake admin delegation; Lake Formation permission management
   *
   * AWS: Lake Formation DataLakeSettings admin roles
   *
   * Validation: Required; array of MdaaRoleRef; supports name, arn, and id references
   */
  readonly lakeFormationAdminRoles: MdaaRoleRef[];
  /**
   * When true, adds the CDK execution role as a Lake Formation admin so CDK
   * deployments can manage Lake Formation resources without manual setup.
   *
   * Use cases: CDK deployment automation; CI/CD Lake Formation management
   *
   * AWS: Lake Formation DataLakeSettings admin role (CDK deploy role)
   *
   * Validation: Optional; boolean
   * @default false
   */
  readonly createCdkLFAdmin?: boolean;
  /**
   * Controls whether IAM_ALLOWED_PRINCIPALS is added by default to new databases
   * and tables. When true, Lake Formation defers to IAM policies on Glue catalog
   * resources. When false, all permissions must be managed exclusively in Lake Formation.
   *
   * Use cases: IAM-based access backward compatibility; Strict Lake Formation governance
   *
   * AWS: Lake Formation DataLakeSettings default permissions
   *
   * Validation: Required; boolean
   */
  readonly iamAllowedPrincipalsDefault: boolean;

  /**
   * IAM Identity Center integration for Lake Formation, enabling SSO-based
   * data lake access and optional cross-account/org sharing via RAM.
   *
   * Use cases: SSO-based Lake Formation access; Cross-account data sharing via Identity Center
   *
   * AWS: IAM Identity Center, Lake Formation, RAM resource shares
   *
   * Validation: Optional; valid IdentityCenterConfig with required instanceId
   */
  readonly iamIdentityCenter?: IdentityCenterConfig;

  /**
   * When true, creates a dedicated Lake Formation admin role for DataZone
   * so DataZone can manage Lake Formation permissions in this account.
   *
   * Use cases: DataZone-managed Lake Formation governance; Cross-service permission coordination
   *
   * AWS: IAM role registered as Lake Formation admin for DataZone
   *
   * Validation: Optional; boolean
   * @default false
   */
  readonly createDataZoneAdminRole?: boolean;

  /**
   * Additional account IDs added to the DataZone admin role's trust policy,
   * allowing DataZone in those accounts to manage Lake Formation in this account.
   * Useful when this account is associated to a DataZone/SageMaker domain in another account.
   *
   * Use cases: Cross-account DataZone governance; Multi-account SageMaker domain integration
   *
   * AWS: IAM role trust policy, DataZone cross-account access
   *
   * Validation: Optional; array of AWS account ID strings; requires createDataZoneAdminRole
   */
  readonly dataZoneAdminTrustAccounts?: string[];

  /**
   * Grants the DataZone manage-access role what it needs to fulfill subscriptions to Redshift
   * tables: the AWS managed policy `AmazonDataZoneRedshiftManageAccessRolePolicy`, read access to
   * Secrets Manager secrets in this account tagged with `AmazonDataZoneDomain`, and decrypt through
   * Secrets Manager. Enable it in every account whose SageMaker projects publish Redshift data
   * sources or declare Redshift `subscriptionTargets`: in a cross-account subscription, the
   * publishing account's role shares the data and the subscribing account's role consumes it.
   *
   * Use cases: Subscribing SageMaker Unified Studio projects to Redshift data products;
   * Granting the manage-access role Redshift subscription permissions as part of the account baseline
   *
   * AWS: IAM managed policies on the DataZone manage-access role
   *
   * Validation: Optional; boolean; requires createDataZoneAdminRole
   * @default false
   */
  readonly enableRedshiftManageAccess?: boolean;

  /**
   * Automates the S3 Tables "Enable integration" action so table buckets in this
   * account and Region are queryable from AWS analytics services (Athena, Redshift,
   * EMR, QuickSight) without a manual console step. When enabled, MDAA creates the
   * `s3tablescatalog` Glue federated catalog, which registers the table bucket
   * location with Lake Formation using IAM access controls. The integration is a
   * single shared resource per account/Region, which is why it belongs in this
   * account-level module.
   *
   * Access posture: the `s3tablescatalog` catalog is created with
   * `IAM_ALLOWED_PRINCIPALS`/`ALL` default database and table permissions and full
   * external table access, regardless of `iamAllowedPrincipalsDefault`. Access to the
   * S3 Tables catalogs is therefore governed by IAM rather than fine-grained Lake
   * Formation grants (this mirrors the S3 console "Enable integration" action).
   *
   * Use cases: Automated S3 Tables analytics enablement; Athena access to Iceberg tables
   *
   * AWS: Glue CreateCatalog (federated `aws:s3tables` catalog), Lake Formation location registration
   *
   * Validation: Optional; valid S3TablesIntegrationConfig with required enabled flag
   */
  readonly s3TablesIntegration?: S3TablesIntegrationConfig;
}

export class LakeFormationSettingsConfigParser extends MdaaAppConfigParser<LakeFormationSettingsConfigContents> {
  public readonly lakeFormationAdminRoleRefs: MdaaRoleRef[];
  public readonly createCdkLFAdmin?: boolean;
  public readonly iamAllowedPrincipalsDefault: boolean;
  public readonly iamIdentityCenter?: IdentityCenterConfig;
  public readonly createDataZoneAdminRole?: boolean;
  readonly dataZoneAdminTrustAccounts?: string[];
  public readonly enableRedshiftManageAccess?: boolean;
  /** Cross account sharing version. If not specified, defaults to latest. */
  public readonly crossAccountVersion?: string;
  /** S3 Tables integration with AWS analytics services. */
  public readonly s3TablesIntegration?: S3TablesIntegrationConfig;

  constructor(stack: Stack, props: MdaaAppConfigParserProps) {
    super(stack, props, configSchema as Schema);

    this.lakeFormationAdminRoleRefs = this.configContents.lakeFormationAdminRoles;
    this.iamAllowedPrincipalsDefault = this.configContents.iamAllowedPrincipalsDefault;
    this.createCdkLFAdmin = this.configContents.createCdkLFAdmin;
    this.iamIdentityCenter = this.configContents.iamIdentityCenter;
    this.crossAccountVersion = this.configContents.crossAccountVersion;
    this.createDataZoneAdminRole = this.configContents.createDataZoneAdminRole;
    this.dataZoneAdminTrustAccounts = this.configContents.dataZoneAdminTrustAccounts;
    this.enableRedshiftManageAccess = this.configContents.enableRedshiftManageAccess;
    this.s3TablesIntegration = this.configContents.s3TablesIntegration;
  }
}
