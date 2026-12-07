/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DomainConfig,
  SageMakerDomainConfig,
  checkUniqueResourceNames,
  dataZoneResourceName,
  generatedDataSourceName,
  FormFieldProps,
  GlossaryTermProps,
  isUnresolvedAtSynth,
  MdaaDatazoneFormType,
  MdaaDatazoneGlossary,
  MdaaDatazoneGlossaryTermRelations,
  MdaaDatazoneProjectProps,
  MdaaDatazoneRedshiftConnection,
  MdaaDatazoneRedshiftSubscriptionTarget,
  MdaaDatazoneS3Connection,
  MdaaDatazoneS3ConnectionProps,
  MdaaSageMakerProject,
  ProjectEnvironmentConfiguration,
  RedshiftConnectionProps,
} from '@aws-mdaa/datazone-constructs';
import { MdaaStringParameter } from '@aws-mdaa/construct';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { LakeFormationSettingsL3Construct } from '@aws-mdaa/lakeformation-settings-l3-construct';
import { Annotations, Arn, ArnFormat, CustomResource, Token } from 'aws-cdk-lib';

import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { CfnDataSource, CfnDataSourceProps, CfnProjectMembership, CfnProjectProfile } from 'aws-cdk-lib/aws-datazone';

import { Construct } from 'constructs';
import { getParamComplianceOverrides } from './blueprint-compliance';
import { ProjectProfilesConfig } from '@aws-mdaa/datazone-constructs/lib/project_profile_config';
import { CfnResourceShare, CfnResourceShareProps } from 'aws-cdk-lib/aws-ram';

import {
  GrantProps,
  LakeFormationAccessControlL3Construct,
  LakeFormationAccessControlL3ConstructProps,
} from '@aws-mdaa/lakeformation-access-control-l3-construct';

export interface NamedSageMakerProjects {
  /** @jsii ignore */
  readonly [name: string]: SageMakerProjectProps;
}

export interface SageMakerProjectProps {
  /**
   * Exact DataZone project name, used verbatim and bypassing MDAA naming conventions.
   * Intended for the user-facing SMUS project title, which is a free-form label chosen
   * by the business and is not derivable from org/env/domain/module metadata. All other
   * resources created by the module keep MDAA naming.
   *
   * AWS: AWS::DataZone::Project Name
   *
   * Validation: Optional; 1-64 chars matching `^[\w -]+$` (spaces and mixed case
   * allowed); must be unique within the DataZone domain.
   */
  readonly nameOverride?: string;

  /**
   * Name of the project profile to use for this project. The profile must
   * target the same account as the project.
   *
   * Use cases: Profile-based project creation; Environment template selection
   *
   * AWS: DataZone project profile reference
   *
   * Validation: Required; string; must match a key in projectProfiles config
   */
  readonly profileName: string;

  /**
   * Per-environment configuration overrides for this project's environments.
   *
   * Use cases: Project-specific environment customization
   *
   * AWS: DataZone project environment configurations
   *
   * Validation: Optional; map of environment name to ProjectEnvironmentConfiguration
   */
  readonly environmentConfigs?: { [name: string]: ProjectEnvironmentConfiguration };
  /**
   * Domain unit path where the project will be created (e.g., /some/domain/unit).
   *
   * Use cases: Project organizational placement; Governance scope targeting
   *
   * AWS: DataZone domain unit for project placement
   *
   * Validation: Optional; slash-delimited domain unit path
   */
  readonly domainUnit?: string;
  /**
   * MDAA user configuration names (from the SageMaker module users section) that
   * receive PROJECT_OWNER designation with full administrative access to the project.
   * These are not DataZone usernames or Identity Center identifiers.
   *
   * Use cases: User-based project ownership; Full project admin access
   *
   * AWS: DataZone project membership with PROJECT_OWNER role
   *
   * Validation: Optional; map of ID to user config name; names must exist in module users config
   */
  readonly ownerUsers?: { [id: string]: string };
  /**
   * MDAA group configuration names (from the SageMaker module groups section) that
   * receive PROJECT_OWNER designation with full administrative access to the project.
   * These are not DataZone group names or Identity Center group identifiers.
   *
   * Use cases: Team-based project ownership; Group admin access
   *
   * AWS: DataZone project membership with PROJECT_OWNER role
   *
   * Validation: Optional; map of ID to group config name; names must exist in module groups config
   */
  readonly ownerGroups?: { [id: string]: string };
  /**
   * MDAA user configuration names that receive PROJECT_CONTRIBUTOR designation
   * with contributor-level access to the project.
   *
   * Use cases: User-based project contribution; Standard project access
   *
   * AWS: DataZone project membership with PROJECT_CONTRIBUTOR role
   *
   * Validation: Optional; map of ID to user config name; names must exist in module users config
   */
  readonly users?: { [id: string]: string };
  /**
   * MDAA group configuration names that receive PROJECT_CONTRIBUTOR designation
   * with contributor-level access to the project.
   *
   * Use cases: Team-based project contribution; Group standard access
   *
   * AWS: DataZone project membership with PROJECT_CONTRIBUTOR role
   *
   * Validation: Optional; map of ID to group config name; names must exist in module groups config
   */
  readonly groups?: { [id: string]: string };

  /**
   * Data sources to import into the project. Each entry is a `databaseName`, which imports a
   * Glue database and grants the project's environment user Lake Formation read permissions on
   * it and its tables; an `s3`, which creates a DataZone S3 connection and grants the project's
   * environment user role IAM read (list and get) on the registered bucket and prefix; or a
   * `redshift`, which imports Redshift tables and views over a connection declared under
   * `connections`.
   *
   * Use cases: Importing existing Glue databases into SageMaker projects; Onboarding raw S3
   * data lake locations into a SMUS project's data catalog; Publishing tables from an existing
   * Redshift warehouse as data products
   *
   * AWS: DataZone data sources with Glue or Redshift run configuration; DataZone connections
   * with S3 properties (AWS::DataZone::Connection)
   *
   * Validation: Optional; map of data source name to DataSourceProps
   */
  readonly dataSources?: { [name: string]: DataSourceProps };

  /**
   * Connections from the project to existing warehouses, created in the project's Tooling
   * environment. Each entry creates one connection, shown in SageMaker Unified Studio under
   * both Data -> Connections and Compute, and publishes its ID to SSM at
   * `<ssmPath>/project/<projectKey>-connection-<key>/connection-id`. One connection can back
   * the project's Redshift data sources (to publish) and its subscription targets (to
   * subscribe). Renaming the map key replaces the connection and changes its ID; without a
   * `nameOverride` the key is also part of the connection's name. Changing the database,
   * secret, host or port updates it in place.
   *
   * Use cases: Linking a bring-your-own Redshift warehouse to a project; Publishing and
   * subscribing on the same warehouse; Per-user Redshift access with IAM or IAM Identity Center
   *
   * AWS: AWS::DataZone::Connection with Redshift properties
   *
   * Validation: Optional; map of connection key to ProjectConnectionProps
   */
  readonly connections?: { [name: string]: ProjectConnectionProps };

  /**
   * Redshift subscription targets, telling DataZone where to materialize Redshift tables this
   * project subscribes to. Each entry creates one subscription target in the project's Tooling
   * environment, bound to one schema of a declared connection's database; approved
   * subscriptions land there as views. Needs Redshift permissions on the account's
   * manage-access role (`lakeformation-settings` `enableRedshiftManageAccess`), or grants fail
   * at subscription approval time rather than at deploy.
   *
   * Use cases: Subscribing to Redshift data products of other domains; Materializing
   * subscribed tables next to the project's own tables
   *
   * AWS: AWS::DataZone::SubscriptionTarget (RedshiftServerlessSubscriptionTargetType or RedshiftSubscriptionTargetType)
   *
   * Validation: Optional; map of target name to RedshiftSubscriptionTargetProps; each must
   * reference a connection with `authentication.type: secret`; no two targets on the same
   * database and schema; a target's schema must not be covered by one of the project's
   * Redshift data sources
   */
  readonly subscriptionTargets?: { [name: string]: RedshiftSubscriptionTargetProps };

  /**
   * Default values for `publishOnImport`, `enableSetting`, `schedule`, `recommendation`,
   * `autoImportDataQualityResult`, and `filterExpressions`, inherited by every Glue
   * (`databaseName`) and Redshift (`redshift`) entry in `dataSources`. A data source that
   * specifies one of these fields itself overrides the default for that field entirely
   * (fields are not deep-merged). Has no effect on an `s3` data source, which has no
   * equivalent properties, and `autoImportDataQualityResult` has no effect on a Redshift
   * data source.
   *
   * Use cases: Consistent run schedule/publishing behavior across many data sources in a
   * producer project
   *
   * AWS: AWS::DataZone::DataSource (defaults applied per-data-source at synth time)
   *
   * Validation: Optional; DataSourceDefaultsProps
   *
   * @default - no defaults; each data source uses DataZone's own defaults for unset fields
   */
  readonly dataSourceDefaults?: DataSourceDefaultsProps;

  /**
   * Metadata form types to create, owned by this project. Each form is defined by
   * a set of fields; MDAA assembles the Smithy model (setting the namespace to the
   * domain ID and the structure name to the form name). Forms are usable across the
   * domain to attach standardized metadata to assets. The map key is used as the form's
   * stable identifier; renaming a key replaces that form type (create-then-delete).
   *
   * Use cases: Data governance metadata standards; Asset metadata enforcement; Searchable custom attributes
   *
   * AWS: DataZone metadata form types (AWS::DataZone::FormType) owned by the project
   *
   * Validation: Optional; map of form name to MetadataFormProps; form name must be a valid Smithy structure name
   */
  readonly metadataForms?: { [formName: string]: MetadataFormProps };

  /**
   * Business glossaries to create, owned by this project. A metadata form field's
   * `glossaryId` may reference a declared glossary here as `"<glossaryName>"`, or a
   * declared term as `"<glossaryName>.<termName>"`, which MDAA resolves to the
   * glossary's deploy-time ID and wires as a CDK dependency, or it may continue to
   * use a literal, pre-existing glossary ID string, unchanged. The map key is used
   * as the glossary's stable identifier; renaming a key replaces that glossary
   * (create-then-delete).
   *
   * Use cases: Business glossary/terminology as code; Linking standardized terms to metadata forms
   *
   * AWS: DataZone business glossaries and terms, owned by the project
   *
   * Validation: Optional; map of glossary name to GlossaryProps
   */
  readonly glossaries?: { [glossaryName: string]: GlossaryProps };
}

export interface GlossaryProps {
  /**
   * Terms to create under this glossary. The map key is used as the term's stable
   * identifier and is the name referenced by a form field's `glossaryId` as
   * `"<glossaryName>.<termName>"`.
   *
   * Use cases: Standardized business terminology; Terms linked to metadata form fields
   *
   * AWS: DataZone business glossary terms
   *
   * Validation: Optional; map of term name to GlossaryTermProps
   * @default - no terms are created
   */
  readonly terms?: { [termName: string]: GlossaryTermProps };
  /**
   * Human-readable description of the glossary.
   *
   * Use cases: Glossary documentation
   *
   * AWS: DataZone glossary description
   *
   * Validation: Optional; string
   */
  readonly description?: string;
  /**
   * Glossary status. DISABLED glossaries are retained but not attachable.
   *
   * Use cases: Staged glossary rollout; Temporarily retiring a glossary
   *
   * AWS: DataZone glossary status
   *
   * Validation: Optional; 'ENABLED' | 'DISABLED'
   * @default ENABLED
   */
  readonly status?: 'ENABLED' | 'DISABLED';
}

export interface MetadataFormProps {
  /**
   * Field definitions for the form. Each entry becomes a member of the generated
   * Smithy structure; declaration order is preserved.
   *
   * Use cases: Custom metadata attributes; Required governance fields; Searchable attributes
   *
   * AWS: Smithy structure members in a DataZone form type model
   *
   * Validation: Required; non-empty map of field name to FormFieldProps
   */
  readonly fields: { [fieldName: string]: FormFieldProps };
  /**
   * Human-readable description of the form type.
   *
   * Use cases: Form documentation; Governance context
   *
   * AWS: DataZone form type description
   *
   * Validation: Optional; string
   */
  readonly description?: string;
  /**
   * Form type status. DISABLED form types are retained but not attachable.
   *
   * Use cases: Staged form rollout; Temporarily retiring a form
   *
   * AWS: DataZone form type status
   *
   * Validation: Optional; 'ENABLED' | 'DISABLED'
   * @default ENABLED
   */
  readonly status?: 'ENABLED' | 'DISABLED';
}

/**
 * Glue-run configuration shared between a project's `dataSourceDefaults` and an
 * individual data source. Any field specified on a data source entirely replaces the
 * corresponding default (fields are not deep-merged); fields omitted on the data source
 * fall back to the default, if any. There is no way to omit an inherited `schedule`
 * other than setting the data source's own `enableSetting` to `DISABLED`, which disables
 * the whole data source rather than just the schedule.
 */
export interface DataSourceDefaultsProps {
  /**
   * Whether assets imported by the data source are automatically published to the
   * project's catalog. When false, imported assets remain in the project inventory
   * and must be published by hand.
   *
   * Use cases: Publish-and-subscribe data mesh models; Automated asset catalog population
   *
   * AWS: AWS::DataZone::DataSource PublishOnImport
   *
   * Validation: Optional; boolean
   *
   * @default false (DataZone default; assets are not auto-published)
   */
  readonly publishOnImport?: boolean;

  /**
   * Whether the data source is enabled to run.
   *
   * AWS: AWS::DataZone::DataSource EnableSetting
   *
   * Validation: Optional; 'ENABLED' | 'DISABLED'
   *
   * @default ENABLED (DataZone default)
   */
  readonly enableSetting?: 'ENABLED' | 'DISABLED';

  /**
   * Schedule on which the data source runs automatically. When omitted, the data source
   * never runs on its own and must be run manually or via another trigger.
   *
   * Use cases: Automated, recurring metadata import
   *
   * AWS: AWS::DataZone::DataSource Schedule (AWS::DataZone::DataSource ScheduleConfiguration)
   *
   * Validation: Optional; DataSourceScheduleProps
   *
   * @default - data source does not run on a schedule
   */
  readonly schedule?: DataSourceScheduleProps;

  /**
   * Business name generation recommendation configuration for assets this data source
   * imports.
   *
   * AWS: AWS::DataZone::DataSource Recommendation (AWS::DataZone::DataSource RecommendationConfiguration)
   *
   * Validation: Optional; DataSourceRecommendationProps
   *
   * @default - business name generation is not enabled
   */
  readonly recommendation?: DataSourceRecommendationProps;

  /**
   * Whether to automatically import AWS Glue Data Quality results as part of the data
   * source run. Glue data sources only.
   *
   * AWS: AWS::DataZone::DataSource Configuration.GlueRunConfiguration.AutoImportDataQualityResult
   *
   * Validation: Optional; boolean; a synth-time error when set directly on an `s3` or
   * `redshift` entry
   *
   * @default true
   */
  readonly autoImportDataQualityResult?: boolean;

  /**
   * Filter expressions limiting which tables in the Glue database, or in each Redshift
   * schema, are imported. When omitted, every table is imported. On a Redshift data source, a
   * `relationalFilters` entry's own `filterExpressions` take precedence over this value.
   *
   * Use cases: Importing a subset of tables from a large shared database
   *
   * AWS: AWS::DataZone::DataSource Configuration.GlueRunConfiguration (or RedshiftRunConfiguration).RelationalFilterConfigurations[].FilterExpressions
   *
   * Validation: Optional; array of DataSourceFilterExpressionProps
   *
   * @default - every table in the database is imported
   */
  readonly filterExpressions?: DataSourceFilterExpressionProps[];
}

/**
 * Valid `AWS::DataZone::DataSource` `ScheduleConfiguration.Timezone` values, per
 * https://docs.aws.amazon.com/datazone/latest/APIReference/API_ScheduleConfiguration.html.
 */
export type DataZoneScheduleTimezone =
  | 'UTC'
  | 'AFRICA_JOHANNESBURG'
  | 'AMERICA_MONTREAL'
  | 'AMERICA_SAO_PAULO'
  | 'ASIA_BAHRAIN'
  | 'ASIA_BANGKOK'
  | 'ASIA_CALCUTTA'
  | 'ASIA_DUBAI'
  | 'ASIA_HONG_KONG'
  | 'ASIA_JAKARTA'
  | 'ASIA_KUALA_LUMPUR'
  | 'ASIA_SEOUL'
  | 'ASIA_SHANGHAI'
  | 'ASIA_SINGAPORE'
  | 'ASIA_TAIPEI'
  | 'ASIA_TOKYO'
  | 'AUSTRALIA_MELBOURNE'
  | 'AUSTRALIA_SYDNEY'
  | 'CANADA_CENTRAL'
  | 'CET'
  | 'CST6CDT'
  | 'ETC_GMT'
  | 'ETC_GMT0'
  | 'ETC_GMT_ADD_0'
  | 'ETC_GMT_ADD_1'
  | 'ETC_GMT_ADD_10'
  | 'ETC_GMT_ADD_11'
  | 'ETC_GMT_ADD_12'
  | 'ETC_GMT_ADD_2'
  | 'ETC_GMT_ADD_3'
  | 'ETC_GMT_ADD_4'
  | 'ETC_GMT_ADD_5'
  | 'ETC_GMT_ADD_6'
  | 'ETC_GMT_ADD_7'
  | 'ETC_GMT_ADD_8'
  | 'ETC_GMT_ADD_9'
  | 'ETC_GMT_NEG_0'
  | 'ETC_GMT_NEG_1'
  | 'ETC_GMT_NEG_10'
  | 'ETC_GMT_NEG_11'
  | 'ETC_GMT_NEG_12'
  | 'ETC_GMT_NEG_13'
  | 'ETC_GMT_NEG_14'
  | 'ETC_GMT_NEG_2'
  | 'ETC_GMT_NEG_3'
  | 'ETC_GMT_NEG_4'
  | 'ETC_GMT_NEG_5'
  | 'ETC_GMT_NEG_6'
  | 'ETC_GMT_NEG_7'
  | 'ETC_GMT_NEG_8'
  | 'ETC_GMT_NEG_9'
  | 'EUROPE_DUBLIN'
  | 'EUROPE_LONDON'
  | 'EUROPE_PARIS'
  | 'EUROPE_STOCKHOLM'
  | 'EUROPE_ZURICH'
  | 'ISRAEL'
  | 'MEXICO_GENERAL'
  | 'MST7MDT'
  | 'PACIFIC_AUCKLAND'
  | 'US_CENTRAL'
  | 'US_EASTERN'
  | 'US_MOUNTAIN'
  | 'US_PACIFIC';

export interface DataSourceScheduleProps {
  /**
   * Cron expression for the data source run schedule, e.g. `cron(0 6 * * ? *)`. DataZone's
   * cron grammar only accepts a single value in the minute and hour fields (no lists,
   * ranges, or step values, e.g. an every-6-hours step); such expressions pass synth
   * but fail at deploy.
   *
   * AWS: AWS::DataZone::DataSource ScheduleConfiguration.Schedule
   *
   * Validation: Required; valid DataZone cron expression with single-value minute/hour fields
   */
  readonly schedule: string;
  /**
   * Timezone the schedule is evaluated in, e.g. `UTC`, `US_EASTERN`.
   *
   * AWS: AWS::DataZone::DataSource ScheduleConfiguration.Timezone
   *
   * Validation: Optional; valid DataZone Timezone enum value
   *
   * @default UTC (DataZone default)
   */
  readonly timezone?: DataZoneScheduleTimezone;
}

export interface DataSourceRecommendationProps {
  /**
   * Whether automatic business name generation is enabled for assets this data source
   * imports.
   *
   * AWS: AWS::DataZone::DataSource RecommendationConfiguration.EnableBusinessNameGeneration
   *
   * Validation: Optional; boolean
   *
   * @default false (DataZone default)
   */
  readonly enableBusinessNameGeneration?: boolean;
}

/**
 * A filter expression controls only which tables the data source imports into the
 * catalog; it is not an access boundary. The project's environment user is still granted
 * Lake Formation read permissions on every table in the database (see `createDataSource`),
 * so an `EXCLUDE`d table remains queryable and should not be relied on to hide sensitive data.
 */
export interface DataSourceFilterExpressionProps {
  /**
   * The filter expression, e.g. a glob pattern matching table names.
   *
   * AWS: AWS::DataZone::DataSource FilterExpression.Expression
   *
   * Validation: Required; 1-2048 chars
   *
   * @minLength 1
   * @maxLength 2048
   */
  readonly expression: string;
  /**
   * Whether the expression includes or excludes matching tables.
   *
   * AWS: AWS::DataZone::DataSource FilterExpression.Type
   *
   * Validation: Required; 'INCLUDE' | 'EXCLUDE'
   */
  readonly type: 'INCLUDE' | 'EXCLUDE';
}

export interface DataSourceMetadataFormProps {
  /**
   * JSON-encoded field values to pre-populate on this form when attached to each asset
   * the data source imports. Must conform to the referenced form type's field schema:
   * every field the form declares `required: true` must be present, and every key must
   * match a field the form declares. Validated at synth time.
   *
   * AWS: AWS::DataZone::DataSource FormInput.Content
   *
   * Validation: Optional; JSON string, max 75000 chars; required if the referenced form
   * declares any required fields; keys must match the form's declared fields
   *
   * @maxLength 75000
   * @default - form is attached with no pre-populated content (only valid if the referenced form declares no required fields)
   */
  readonly content?: string;
}

/**
 * A project data source: a Glue database, a raw S3 location or a Redshift connection, plus
 * optional run/publish behavior. Exactly one of `databaseName`, `s3` or `redshift` is
 * required; this is enforced at synth time (not via the JSON schema, since the
 * mutually-exclusive fields sit alongside other, non-exclusive optional fields here). The
 * inherited `DataSourceDefaultsProps` fields (and `metadataForms`) apply to `databaseName` and
 * `redshift` entries, except `autoImportDataQualityResult`, which is Glue-only. Setting a field
 * directly on an entry it does not apply to is a synth-time error, since the entry's resource
 * has no equivalent property. Values an entry inherits from the project's
 * `dataSourceDefaults` are silently not applied instead, since a project-level default is not
 * a misconfiguration of the entry itself.
 */
export interface DataSourceProps extends DataSourceDefaultsProps {
  /**
   * Name to use verbatim, bypassing MDAA naming. For a `databaseName` or `redshift` entry it is
   * the data source's name, and changing it renames the data source in place. For an `s3` entry
   * it is the S3 connection's name, and setting or changing it replaces the connection, giving it
   * a new ID. Connection names are unique per project and a replacement is created before the
   * old connection is deleted, so renaming an `s3` entry's key or module while keeping its
   * override must change the override in the same deploy, or remove the old entry in an earlier
   * deploy.
   *
   * Use cases: Business-facing data source and connection names in SageMaker Unified Studio
   *
   * AWS: AWS::DataZone::DataSource Name, or AWS::DataZone::Connection Name for an `s3` entry
   *
   * Validation: Optional; 1-256 characters, or for an `s3` entry 1-64 characters matching
   * `^[\w][\w.-]*$`; unique among the project's data sources (or, for `s3`, its connections)
   *
   * @minLength 1
   * @maxLength 256
   * @default - generated from the naming config and the data source key
   */
  readonly nameOverride?: string;
  /**
   * Glue database name to use as the data source. The project's environment user
   * will be granted Lake Formation read permissions on this database and its tables.
   * Mutually exclusive with `s3` and `redshift`.
   *
   * Use cases: Glue database import; Data asset registration
   *
   * AWS: Glue database referenced as a DataZone data source
   *
   * Validation: Exactly one of databaseName, s3 or redshift is required; valid Glue database name
   */
  readonly databaseName?: string;

  /**
   * S3 location to register as a data source. Mutually exclusive with `databaseName` and
   * `redshift`.
   *
   * Use cases: Onboarding raw S3 data lake locations into a SMUS project's data catalog
   *
   * AWS: DataZone connection with S3 properties (AWS::DataZone::Connection)
   *
   * Validation: Exactly one of databaseName, s3 or redshift is required
   */
  readonly s3?: S3DataSourceProps;

  /**
   * Redshift tables and views to import over one of the project's `connections`. Imports go
   * through the connection, which supplies the warehouse, database and credentials; no Lake
   * Formation grant is made. Mutually exclusive with `databaseName` and `s3`. Pointing an
   * existing data source at another connection recreates it. Subscriptions to its assets need
   * `lakeformation-settings` `enableRedshiftManageAccess` in this account, and the
   * `AmazonDataZoneProject=<projectId>` tag on the connection's secret, or they fail at approval.
   *
   * Use cases: Publishing Redshift tables from a bring-your-own warehouse as data products
   *
   * AWS: AWS::DataZone::DataSource of type REDSHIFT (Configuration.RedshiftRunConfiguration)
   *
   * Validation: Exactly one of databaseName, s3 or redshift is required; RedshiftDataSourceProps
   */
  readonly redshift?: RedshiftDataSourceProps;

  /**
   * Metadata forms, declared under this project's `metadataForms`, to attach to every
   * asset this data source imports. Map key must match a key declared under
   * `metadataForms`, must reference an `ENABLED` form, and `content` must satisfy that
   * form's required fields; applies to Glue database and Redshift data sources (a
   * synth-time error on an `s3` entry).
   *
   * Use cases: Pre-populating governance metadata on imported assets
   *
   * AWS: AWS::DataZone::DataSource AssetFormsInput
   *
   * Validation: Optional; map of declared metadataForms key to DataSourceMetadataFormProps;
   * max 10 entries; each key must exist in this project's metadataForms
   *
   * @maxProperties 10
   * @default - no metadata forms are attached
   */
  readonly metadataForms?: { [formName: string]: DataSourceMetadataFormProps };
}

/** A Redshift data source over a declared project connection. */
export interface RedshiftDataSourceProps {
  /**
   * Key of the project connection to import through.
   *
   * Use cases: Reusing one connection for publishing and subscribing
   *
   * AWS: AWS::DataZone::DataSource ConnectionIdentifier
   *
   * Validation: Required; must match a key in this project's `connections`
   */
  readonly connection: string;
  /**
   * Databases and schemas to import. The database must be the connection's database. Keep
   * schemas that hold this project's subscription targets out of these filters, so that
   * subscribed views are not imported as the project's own assets.
   *
   * Use cases: Publishing one schema of a warehouse; Importing a subset of tables
   *
   * AWS: AWS::DataZone::DataSource Configuration.RedshiftRunConfiguration.RelationalFilterConfigurations
   *
   * Validation: Optional; non-empty array of RedshiftRelationalFilterProps
   *
   * @minItems 1
   * @default - every schema in the connection's database
   */
  readonly relationalFilters?: RedshiftRelationalFilterProps[];
}

/** A database/schema filter of a Redshift data source. */
export interface RedshiftRelationalFilterProps {
  /**
   * Database to import from. DataZone rejects a database other than the connection's, so a
   * mismatch fails synth. Compared case-insensitively, as Redshift folds unquoted identifiers to
   * lower case; the data source uses the connection's spelling.
   *
   * AWS: AWS::DataZone::DataSource RelationalFilterConfiguration.DatabaseName
   *
   * Validation: Optional; must name the connection's `databaseName` (case-insensitive)
   *
   * @default - the connection's databaseName
   */
  readonly databaseName?: string;
  /**
   * Schema to import from. It must already exist in the connection's database when the module
   * deploys: DataZone checks it when it creates the data source, and the deploy fails otherwise.
   *
   * AWS: AWS::DataZone::DataSource RelationalFilterConfiguration.SchemaName
   *
   * Validation: Optional; 1-128 characters; must exist in the database at deploy time
   *
   * @minLength 1
   * @maxLength 128
   * @default - every schema in the database
   */
  readonly schemaName?: string;
  /**
   * Filter expressions limiting which tables and views in the schema are imported. Takes
   * precedence over the data source's (or `dataSourceDefaults`') `filterExpressions`.
   *
   * AWS: AWS::DataZone::DataSource RelationalFilterConfiguration.FilterExpressions
   *
   * Validation: Optional; array of DataSourceFilterExpressionProps
   *
   * @default - the data source's filterExpressions; every table and view when none are set
   */
  readonly filterExpressions?: DataSourceFilterExpressionProps[];
}

/** A project connection to an existing warehouse. Only Redshift connections are supported. */
export interface ProjectConnectionProps {
  /**
   * Connection name to use verbatim, bypassing MDAA naming. Changing it replaces the connection,
   * giving it a new ID that anything built on the old one must pick up. Renaming the connection
   * key or the module also replaces it, since either changes the connection's CloudFormation
   * resource. Connection names are unique per project and the new connection is created before
   * the old one is deleted, so with an override set, a key rename, module rename or
   * `authentication.type` switch must change the override in the same deploy, or remove the old
   * entry in an earlier deploy.
   *
   * Use cases: Business-facing connection names in SageMaker Unified Studio; Names independent
   * of the org, environment and domain prefix MDAA naming adds
   *
   * AWS: AWS::DataZone::Connection Name
   *
   * Validation: Optional; 1-64 characters matching `^[\w][\w.-]*$`; unique among the project's
   * connections (including `s3` data sources)
   *
   * @minLength 1
   * @default - generated from the naming config and the connection key
   */
  readonly nameOverride?: string;
  /**
   * Description of the connection, shown in the SageMaker Unified Studio portal.
   *
   * AWS: AWS::DataZone::Connection Description
   *
   * Validation: Optional; at most 128 characters
   */
  readonly description?: string;
  /**
   * Existing Redshift Serverless workgroup or provisioned cluster to connect to. MDAA does not
   * create or tag the warehouse: the workgroup and namespace need the
   * `for-use-with-all-datazone-projects=true` tag and no `AmazonDataZoneEnvironment` tag, and
   * the secret needs the tags described on `authentication.secretArn`.
   *
   * Use cases: Bring-your-own Redshift provisioned by another team or IaC tool
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties
   *
   * Validation: Required; RedshiftConnectionProps
   */
  readonly redshift: RedshiftConnectionProps;
  /**
   * IAM role DataZone assumes to reach a warehouse in another account. Not supported with
   * `redshift.authentication.type: idc`, which requires the project and the warehouse to be in
   * the same account.
   *
   * Use cases: Cross-account Redshift access
   *
   * AWS: AWS::DataZone::Connection AwsLocation.AccessRole
   *
   * Validation: Optional; MdaaRoleRef (use `arn` for a role in another account)
   */
  readonly accessRole?: MdaaRoleRef;
}

/** An asset type a Redshift subscription target can accept. */
export type RedshiftSubscriptionAssetType = 'RedshiftTableAssetType' | 'RedshiftViewAssetType';

/** A Redshift subscription target on a declared project connection. */
export interface RedshiftSubscriptionTargetProps {
  /**
   * Subscription target name to use verbatim, bypassing MDAA naming. Shown to subscribers when
   * they pick where a subscription lands. Changing it renames the target in place.
   *
   * Use cases: Business-facing subscription target names
   *
   * AWS: AWS::DataZone::SubscriptionTarget Name
   *
   * Validation: Optional; 1-256 characters; unique among the project's subscription targets
   *
   * @minLength 1
   * @maxLength 256
   * @default - generated from the naming config and the target key
   */
  readonly nameOverride?: string;
  /**
   * Key of the project connection supplying the workgroup or cluster, the database and the
   * secret. The connection must use `authentication.type: secret`.
   *
   * AWS: AWS::DataZone::SubscriptionTarget SubscriptionTargetConfig (Redshift config form)
   *
   * Validation: Required; must match a key in this project's `connections`
   */
  readonly connection: string;
  /**
   * Schema in the connection's database where subscribed tables are materialized as views.
   * DataZone binds a subscription target to one database and schema, so subscribing into
   * several schemas needs one target each. Changing it updates the target in place.
   *
   * Use cases: Keeping each producer domain's subscribed tables in their own schema
   *
   * AWS: AWS::DataZone::SubscriptionTarget SubscriptionTargetConfig content schemaName
   *
   * Validation: Required; non-empty; unique per database within the project
   *
   * @minLength 1
   */
  readonly schemaName: string;
  /**
   * Asset types the target accepts.
   *
   * AWS: AWS::DataZone::SubscriptionTarget ApplicableAssetTypes
   *
   * Validation: Optional; non-empty array of 'RedshiftTableAssetType' | 'RedshiftViewAssetType'
   *
   * @minItems 1
   * @default ['RedshiftTableAssetType', 'RedshiftViewAssetType']
   */
  readonly applicableAssetTypes?: RedshiftSubscriptionAssetType[];
  /**
   * Role DataZone assumes to fulfill subscriptions into this target. Needs Redshift and Secrets
   * Manager permissions, which `lakeformation-settings` `enableRedshiftManageAccess` grants to
   * its manage-access role.
   *
   * Use cases: Using a manage-access role other than the account's lakeformation-settings one
   *
   * AWS: AWS::DataZone::SubscriptionTarget ManageAccessRole
   *
   * Validation: Optional; MdaaRoleRef
   *
   * @default - the lakeformation-settings manage-access role, read from SSM at /lakeformation-settings/datazone-manage-access-role-arn
   */
  readonly manageAccessRole?: MdaaRoleRef;
}

export interface S3DataSourceProps {
  /**
   * Name of the S3 bucket to register as the data source. Accepts a literal bucket name or
   * an MDAA `ssm-org:`/`ssm-domain:` reference to a bucket created by another module
   * (e.g. `ssm-org:/shared/datalake/bucket/research/name`).
   *
   * AWS: AWS::DataZone::Connection S3Properties.S3Uri (bucket component)
   *
   * Validation: Required; valid S3 bucket name, or an `ssm-org:`/`ssm-domain:` reference
   */
  readonly bucketName: string;
  /**
   * Key prefix within the bucket to register, e.g. `raw/`. When omitted, registers the whole
   * bucket and grants the project's environment user role IAM read over the whole bucket
   * rather than a scoped prefix.
   *
   * AWS: AWS::DataZone::Connection S3Properties.S3Uri (prefix component)
   *
   * Validation: Optional; S3 key prefix
   *
   * @default ''
   */
  readonly prefix?: string;
  /**
   * Whether to register an S3 Access Grants location for the connection.
   *
   * AWS: AWS::DataZone::Connection S3Properties.RegisterS3AccessGrantLocation
   *
   * Validation: Optional; boolean
   */
  readonly registerS3AccessGrantLocation?: boolean;
  /**
   * S3 Access Grants location ID to associate with the connection.
   *
   * AWS: AWS::DataZone::Connection S3Properties.S3AccessGrantLocationId
   *
   * Validation: Optional; valid S3 Access Grants location ID
   */
  readonly s3AccessGrantLocationId?: string;
}

/**
 * A project's declared `metadataForms` entry: the construct created for it (for the
 * synth-time-unresolved form type revision) alongside the config it was declared with
 * (for `status`/`fields`, which are only known from config, not from the construct).
 */
interface DeclaredMetadataForm {
  readonly formType: MdaaDatazoneFormType;
  readonly props: MetadataFormProps;
}

/** Internal, non-jsii-exported options for `createDataSource`. */
interface CreateDataSourceOptions {
  readonly projectName: string;
  readonly project: MdaaSageMakerProject;
  readonly dataSourceName: string;
  readonly dataSourceProps: DataSourceProps;
  readonly dataSourceDefaults: DataSourceDefaultsProps | undefined;
  readonly declaredMetadataForms: { [formName: string]: DeclaredMetadataForm };
  readonly declaredConnections: ReadonlyMap<string, MdaaDatazoneRedshiftConnection>;
}

/** Internal, non-jsii-exported options for `createProjectDataResources`. */
interface CreateProjectDataResourcesOptions {
  readonly projectName: string;
  readonly project: MdaaSageMakerProject;
  readonly projectProps: SageMakerProjectProps;
  readonly declaredMetadataForms: { [formName: string]: DeclaredMetadataForm };
}

/** Internal, non-jsii-exported options for `buildRedshiftRelationalFilters`. */
interface BuildRedshiftRelationalFiltersOptions {
  readonly context: string;
  readonly connection: MdaaDatazoneRedshiftConnection;
  readonly filters: RedshiftRelationalFilterProps[] | undefined;
  readonly defaultFilterExpressions: DataSourceFilterExpressionProps[] | undefined;
}

/** Internal, non-jsii-exported options for `createSubscriptionTargets`. */
interface CreateSubscriptionTargetsOptions {
  readonly projectName: string;
  readonly project: MdaaSageMakerProject;
  readonly projectProps: SageMakerProjectProps;
  readonly declaredConnections: ReadonlyMap<string, MdaaDatazoneRedshiftConnection>;
}

/**
 * A Redshift database/schema location: covered by a data source filter (`schemaName` undefined
 * means every schema of the database), or claimed by a subscription target.
 */
interface RedshiftLocation {
  readonly owner: string;
  readonly connection: MdaaDatazoneRedshiftConnection;
  readonly databaseName: string;
  readonly schemaName?: string;
}

/** Internal, non-jsii-exported options for `resolveDataSourceMetadataForms`. */
interface ResolveDataSourceMetadataFormsOptions {
  readonly projectName: string;
  readonly dataSourceName: string;
  readonly formRefs: { [formName: string]: DataSourceMetadataFormProps } | undefined;
  readonly declaredForms: { [formName: string]: DeclaredMetadataForm };
}

/** A term declared under some project glossary, keyed `"<glossaryName>.<termName>"`. */
interface DeclaredTerm {
  readonly glossaryName: string;
  readonly termName: string;
  readonly termProps: GlossaryTermProps;
}

/** A resolved `relatesTo` entry: either another declared term, or a literal term ID. */
type ResolvedEdge = { readonly targetKey: string } | { readonly literalId: string };

/** Internal, non-jsii-exported context shared by the `relatesTo` resolution helpers. */
interface RelatesToContext {
  readonly projectName: string;
  readonly glossaries: { [glossaryName: string]: GlossaryProps };
  readonly declaredTerms: Map<string, DeclaredTerm>;
  readonly glossaryKeyOwners: Map<string, string>;
}

/**
 * Data source fields that only apply to a Glue (`databaseName`) or Redshift (`redshift`) data
 * source. An `AWS::DataZone::Connection` (the `s3` entry's resource) has no equivalent properties.
 */
const NON_S3_DATASOURCE_FIELDS: ReadonlyArray<keyof DataSourceProps> = [
  'publishOnImport',
  'enableSetting',
  'schedule',
  'recommendation',
  'autoImportDataQualityResult',
  'filterExpressions',
  'metadataForms',
];

/** Data source fields with no equivalent on a Redshift data source's run configuration. */
const NON_REDSHIFT_DATASOURCE_FIELDS: ReadonlyArray<keyof DataSourceProps> = ['autoImportDataQualityResult'];

/**
 * Whether two Redshift identifiers are known to be the same at synth time. Identical strings
 * match even when unresolved (the same SSM reference); otherwise only resolved values are
 * compared, case-insensitively as Redshift folds unquoted identifiers to lower case.
 */
function sameRedshiftIdentifier(a: string, b: string): boolean {
  return a === b || (!isUnresolvedAtSynth(a) && !isUnresolvedAtSynth(b) && a.toLowerCase() === b.toLowerCase());
}

/**
 * Whether two connections reach the same warehouse. Workgroup and cluster names are unique only
 * per account and Region, so the endpoint host must match too.
 */
function sameWarehouse(a: MdaaDatazoneRedshiftConnection, b: MdaaDatazoneRedshiftConnection): boolean {
  if (!sameRedshiftIdentifier(a.redshift.host, b.redshift.host)) {
    return false;
  }
  const aWorkgroup = a.redshift.workgroupName;
  const bWorkgroup = b.redshift.workgroupName;
  if (aWorkgroup !== undefined || bWorkgroup !== undefined) {
    return aWorkgroup !== undefined && bWorkgroup !== undefined && sameRedshiftIdentifier(aWorkgroup, bWorkgroup);
  }
  return sameRedshiftIdentifier(a.redshift.clusterName ?? '', b.redshift.clusterName ?? '');
}

const MAX_SCHEMA_NAME_LENGTH = 128;

/** Throws unless a relational filter's `schemaName` is unset, unresolved at synth, or 1-128 characters. */
function checkRelationalFilterSchema(context: string, schemaName: string | undefined): void {
  if (
    schemaName !== undefined &&
    !isUnresolvedAtSynth(schemaName) &&
    (schemaName.trim().length === 0 || schemaName.length > MAX_SCHEMA_NAME_LENGTH)
  ) {
    throw new Error(`${context}: relationalFilters 'schemaName' must be 1-${MAX_SCHEMA_NAME_LENGTH} characters.`);
  }
}

/** Whether `inner` (a subscription target's schema) falls within `outer`. */
function locationCovers(outer: RedshiftLocation, inner: RedshiftLocation): boolean {
  return (
    sameWarehouse(outer.connection, inner.connection) &&
    sameRedshiftIdentifier(outer.databaseName, inner.databaseName) &&
    (outer.schemaName === undefined ||
      (inner.schemaName !== undefined && sameRedshiftIdentifier(outer.schemaName, inner.schemaName)))
  );
}

/**
 * Per-field merge of a data source's run/publish options against the project's
 * `dataSourceDefaults`. A plain object spread (`{ ...defaults, ...overrides }`) is not
 * used because a key present on `overrides` but explicitly `undefined` — which only a
 * programmatic (non-YAML) caller can produce, since the JSON schema rejects
 * null/undefined — would wipe a set default; `??` instead falls back to the default for
 * any field the data source leaves `undefined`. Object/array fields (`schedule`,
 * `recommendation`, `filterExpressions`) are still not deep-merged: a value present on
 * `overrides` fully replaces the matching default.
 */
export function resolveDataSourceDefaults(
  defaults: DataSourceDefaultsProps | undefined,
  overrides: DataSourceDefaultsProps,
): DataSourceDefaultsProps {
  return {
    publishOnImport: overrides.publishOnImport ?? defaults?.publishOnImport,
    enableSetting: overrides.enableSetting ?? defaults?.enableSetting,
    schedule: overrides.schedule ?? defaults?.schedule,
    recommendation: overrides.recommendation ?? defaults?.recommendation,
    autoImportDataQualityResult: overrides.autoImportDataQualityResult ?? defaults?.autoImportDataQualityResult,
    filterExpressions: overrides.filterExpressions ?? defaults?.filterExpressions,
  };
}

export interface SagemakerProjectL3ConstructProps extends MdaaL3ConstructProps {
  /**
   * SSM parameter base name containing SageMaker domain configuration. Allows
   * all required domain config (domain ID, blueprint IDs, domain unit IDs) to be
   * pulled from SSM and APIs. If omitted, the full domainConfig object must be
   * provided instead.
   *
   * Use cases: Dynamic domain config resolution; Decoupled domain/project deployments
   *
   * AWS: SSM Parameter Store for SageMaker domain configuration
   *
   * Validation: Optional; valid SSM parameter name; mutually exclusive with domainConfig
   */
  readonly domainConfigSSMParam?: string;
  /**
   * Direct domain configuration object for SageMaker project setup. Use this
   * when SSM-based config resolution is not desired. Mutually exclusive with
   * domainConfigSSMParam.
   *
   * Use cases: Inline domain config; Testing; Single-stack deployments
   *
   * AWS: SageMaker (DataZone V2) domain configuration
   *
   * Validation: Optional; valid SageMakerDomainConfig; mutually exclusive with domainConfigSSMParam
   */
  readonly domainConfig?: SageMakerDomainConfig;

  /**
   * SageMaker projects to create in the domain. Each project references a
   * project profile and can include data sources and membership assignments.
   *
   * Use cases: Project deployment; Data source registration; Team membership
   *
   * AWS: DataZone projects with profile-based environment provisioning
   *
   * Validation: Optional; valid NamedSageMakerProjects
   */
  readonly projects?: NamedSageMakerProjects;
  /**
   * Project profiles defining environment blueprints and deployment configurations.
   * Profiles are reusable templates that determine which environments are provisioned
   * when a project is created.
   *
   * Use cases: Standardized project templates; Blueprint environment bundling
   *
   * AWS: DataZone project profiles with environment configurations
   *
   * Validation: Optional; valid NamedProjectProfiles
   */
  readonly projectProfiles?: NamedProjectProfiles;
  /**
   * Reusable environment templates that can be referenced by project profiles
   * via the environmentsTemplate property. Template environments are merged
   * with profile-specific environments.
   *
   * Use cases: Shared environment definitions; DRY profile configuration
   *
   * AWS: DataZone project profile environment templates
   *
   * Validation: Optional; map of template name to NamedProfileEnvironmentConfigs
   */
  readonly projectProfileEnvironmentsTemplates?: { [name: string]: NamedProfileEnvironmentConfigs };
}

export interface ProjectProfileProps {
  /**
   * Domain unit path within the DataZone domain where this project profile
   * is scoped. Uses slash-delimited paths (e.g., /root/team-a).
   *
   * Use cases: Profile scoping to organizational units; Governance boundary control
   *
   * AWS: DataZone domain unit for project profile scoping
   *
   * Validation: Optional; valid domain unit path string
   */
  readonly domainUnit?: string;
  /**
   * Named environment configurations for this profile. Each key is a blueprint
   * name that must exist in the domain's enabled blueprints. Merged with
   * environments from the referenced environmentsTemplate.
   *
   * Use cases: Profile-specific environment definitions; Blueprint parameter overrides
   *
   * AWS: DataZone project profile environment configurations
   *
   * Validation: Optional; valid NamedProfileEnvironmentConfigs
   */
  readonly environments?: NamedProfileEnvironmentConfigs;
  /**
   * Target AWS account ID for the profile's environments. Defaults to the
   * deploying stack's account if omitted.
   *
   * Use cases: Cross-account project profiles; Account-specific environment targeting
   *
   * AWS: Target account for DataZone environment provisioning
   *
   * Validation: Optional; valid 12-digit AWS account ID
   */
  readonly account?: string;
  /**
   * Target AWS region for the profile's environments. Defaults to the
   * deploying stack's region if omitted.
   *
   * Use cases: Cross-region project profiles; Region-specific environment targeting
   *
   * AWS: Target region for DataZone environment provisioning
   *
   * Validation: Optional; valid AWS region identifier
   */
  readonly region?: string;
  /**
   * Name of an environment template from projectProfileEnvironmentsTemplates.
   * Template environments are merged with this profile's environments by
   * environment name. An environment the profile also lists, including the
   * reserved Tooling and DataLake, replaces the template's entry for it
   * entirely; its fields are not merged with the template's.
   *
   * Use cases: Reusable environment definitions; Template-based profile configuration
   *
   * AWS: DataZone project profile environment template reference
   *
   * Validation: Optional; must match a key in projectProfileEnvironmentsTemplates
   */
  readonly environmentsTemplate?: string;
}

export interface NamedProfileEnvironmentConfigs {
  /** @jsii ignore */
  readonly [name: string]: ProfileEnvironmentConfig;
}

export interface ParameterOverrideProps {
  /**
   * Whether this parameter can be edited by project creators. When false,
   * the value is locked to the profile-defined value.
   *
   * Use cases: Compliance-enforced parameters; Locked vs. flexible overrides
   *
   * AWS: DataZone project profile parameter editability
   *
   * Validation: Optional; boolean
   */
  readonly isEditable?: boolean;
  /**
   * Override value for this blueprint parameter.
   *
   * Use cases: Default parameter values; Compliance-enforced settings
   *
   * AWS: DataZone project profile parameter value
   *
   * Validation: Optional; string
   */
  readonly value?: string;
}

export interface ProfileEnvironmentConfig {
  /**
   * When the environment is deployed relative to project creation.
   * ON_CREATE deploys immediately; ON_DEMAND requires manual trigger.
   * The reserved DataLake environment defaults to ON_CREATE. The reserved
   * Tooling environment is always ON_CREATE, because the other environments
   * depend on it; ON_DEMAND on Tooling is ignored with a synth warning.
   *
   * Use cases: Automatic vs. manual environment provisioning; On-demand DataLake (Lakehouse) environment
   *
   * AWS: DataZone environment deployment mode
   *
   * Validation: Optional; 'ON_CREATE' | 'ON_DEMAND'; Tooling is always ON_CREATE
   */
  readonly deploymentMode?: 'ON_CREATE' | 'ON_DEMAND';
  /**
   * Numeric order for environment deployment. Lower numbers deploy first.
   * Tooling is always order 1, DataLake is always order 2; any other value
   * on either is ignored with a synth warning. Give a custom environment
   * that depends on Tooling or DataLake a higher order.
   *
   * Use cases: Ordered environment provisioning; Dependency sequencing
   *
   * AWS: DataZone environment deployment order
   *
   * Validation: Optional; integer from 0 to 16 (DataZone limit); fixed for Tooling (1) and DataLake (2)
   * @TJS-type integer
   * @minimum 0
   * @maximum 16
   */
  readonly deploymentOrder?: number;
  /**
   * Blueprint parameter overrides for this environment configuration.
   * Supports per-parameter value and editability settings.
   *
   * Use cases: Blueprint-specific parameter customization; Compliance overrides
   *
   * AWS: DataZone project profile environment parameters
   *
   * Validation: Optional; object with overrides map of parameter name to ParameterOverrideProps
   *
   * @jsii ignore
   */
  readonly parameters?: { overrides: { [name: string]: ParameterOverrideProps } };
}

export interface NamedProjectProfiles {
  /** @jsii ignore */
  readonly [name: string]: ProjectProfileProps;
}

export class SagemakerProjectL3Construct extends MdaaL3Construct {
  // DataZone's AWS::DataZone::DataSource AssetFormsInput accepts at most 10 entries.
  private static readonly MAX_METADATA_FORMS_PER_DATASOURCE = 10;
  // The reserved environments' fixed settings: every other environment depends on Tooling.
  private static readonly TOOLING_DEPLOYMENT_MODE = 'ON_CREATE';
  private static readonly TOOLING_DEPLOYMENT_ORDER = 1;
  private static readonly DATALAKE_DEPLOYMENT_ORDER = 2;

  protected readonly props: SagemakerProjectL3ConstructProps;

  public readonly projects: { [name: string]: MdaaSageMakerProject };

  constructor(scope: Construct, id: string, props: SagemakerProjectL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    const domainConfig = props.domainConfigSSMParam
      ? new SageMakerDomainConfig(this, 'domain-config-parser', {
          ssmParamBase: props.domainConfigSSMParam,
          naming: props.naming,
          refresh: true, //Ensures that newly added blueprints can be referenced
        })
      : props.domainConfig;

    if (!domainConfig) {
      throw new Error('One of domainConfig or domainConfigSSMParam must be specified');
    }
    const createdProjectProfiles = this.createProjectProfiles(domainConfig);
    const projectProfilesConfig = new ProjectProfilesConfig(this, 'project-profiles-config', {
      projectProfileIds: createdProjectProfiles,
      ssmParamBase: domainConfig.ssmParamBase,
    });
    const projectProfilesConfigParams = projectProfilesConfig.createProjectProfileParams();

    const projectProfileAccounts = Object.entries(props.projectProfiles || {})
      .filter(x => x[1].account != undefined)
      .map(x => x[1].account as string);

    if (projectProfileAccounts.length > 0) {
      // Create RAM share for project profile config SSM parameters
      // This will allow project profile Ids to be resolved from profile names in
      // associated accounts.
      const configParamRamShareProps: CfnResourceShareProps = {
        name: this.props.naming
          .withResourceType(MdaaResourceType.RAM_RESOURCE_SHARE)
          .resourceName(`project-profiles-config-ssm`),
        resourceArns: projectProfilesConfigParams,
        principals: projectProfileAccounts,
      };
      new CfnResourceShare(scope, `profiles-config-ram-share`, configParamRamShareProps);
    }

    const glossaryKeyOwners = this.collectGlossaryKeyOwners(props.projects);
    this.projects = this.createProjects(domainConfig, projectProfilesConfig, glossaryKeyOwners);
  }

  /**
   * Collects the project owning each declared glossary key across all projects, throwing at
   * synth if two projects declare the same key: glossary names are unique per domain, and a
   * `glossaryId` reference only resolves within its declaring project, so a reused key would
   * create two same-named glossaries and an ambiguous reference.
   */
  private collectGlossaryKeyOwners(
    projects: { [projectName: string]: SageMakerProjectProps } | undefined,
  ): Map<string, string> {
    const owners = new Map<string, string>();
    const duplicates: string[] = [];
    Object.entries(projects || {}).forEach(([projectName, projectProps]) => {
      Object.keys(projectProps.glossaries || {}).forEach(glossaryKey => {
        const existingOwner = owners.get(glossaryKey);
        if (existingOwner) {
          duplicates.push(`'${glossaryKey}' (declared by both '${existingOwner}' and '${projectName}')`);
        } else {
          owners.set(glossaryKey, projectName);
        }
      });
    });
    if (duplicates.length > 0) {
      throw new Error(
        `Duplicate glossary key(s) declared across projects: ${duplicates.join(', ')}. Glossary names ` +
          'must be unique within a domain, and a glossaryId reference only resolves within its ' +
          'declaring project, so reusing a key across projects would create two same-named glossaries ' +
          'and an ambiguous reference.',
      );
    }
    return owners;
  }

  private createProjectProfiles(domainConfig: DomainConfig): { [key: string]: string } {
    // Warn per template, not per profile using it, so each ignored setting is reported once.
    Object.entries(this.props.projectProfileEnvironmentsTemplates || {}).forEach(([templateName, templateEnvs]) =>
      this.warnIgnoredReservedEnvSettings(`projectProfileEnvironmentsTemplates.${templateName}`, templateEnvs),
    );
    return Object.fromEntries(
      Object.entries(this.props.projectProfiles || {}).map(([profileName, profileProps]) => {
        const profile = this.createProjectProfile(
          this,
          profileName,
          profileProps,
          domainConfig,
          this.props.projectProfileEnvironmentsTemplates,
        );
        return [profileName, profile.attrId];
      }),
    );
  }

  private createProjects(
    domainConfig: SageMakerDomainConfig,
    projectProfilesConfig: ProjectProfilesConfig,
    glossaryKeyOwners: Map<string, string>,
  ): { [name: string]: MdaaSageMakerProject } {
    return Object.fromEntries(
      Object.entries(this.props.projects || {}).map(([projectName, projectProps]) => {
        const projectAndDataSources = this.createSageMakerProject(
          this,
          projectName,
          projectProps,
          domainConfig,
          projectProfilesConfig,
          glossaryKeyOwners,
        );
        return [projectName, projectAndDataSources];
      }),
    );
  }

  private createSageMakerProject(
    scope: Construct,
    projectName: string,
    projectProps: SageMakerProjectProps,
    domainConfig: SageMakerDomainConfig,
    projectProfilesConfig: ProjectProfilesConfig,
    glossaryKeyOwners: Map<string, string>,
  ): MdaaSageMakerProject {
    const projectProfileId = projectProfilesConfig.getProjectProfileId(projectProps.profileName);

    const constructProps: MdaaDatazoneProjectProps = {
      name: projectName,
      nameOverride: projectProps.nameOverride,
      naming: this.props.naming,
      domainConfig: domainConfig,
      projectProfileId: projectProfileId,
      domainUnit: projectProps.domainUnit,
      ownerGroups: projectProps.ownerGroups,
      ownerUsers: projectProps.ownerUsers,
      users: projectProps.users,
      groups: projectProps.groups,
      environmentConfigurations: projectProps.environmentConfigs,
    };
    const project = new MdaaSageMakerProject(scope, `project-${projectName}`, constructProps);

    const createdGlossaries = Object.fromEntries(
      Object.entries(projectProps.glossaries || {}).map(([glossaryName, glossaryProps]) => {
        return [glossaryName, this.createGlossary(project, glossaryName, glossaryProps)];
      }),
    );
    // Resolved after every glossary/term in the project exists, since a term's relatesTo may
    // reference a term in a different (sibling) glossary.
    this.createTermRelations(project, createdGlossaries, {
      projectName,
      glossaries: projectProps.glossaries || {},
      declaredTerms: SagemakerProjectL3Construct.buildDeclaredTerms(projectProps.glossaries || {}),
      glossaryKeyOwners,
    });

    // When this project's domain lives in a different account, CreateFormType must be called
    // from a principal in that account -- see MdaaDatazoneFormType's assumeRoleArn. The target
    // is this account's own narrowly-scoped form-type bridge role in the domain account (see
    // CommonDomainHelper.createFormTypeBridgeRoles), not the domain's general-purpose
    // custom-resource role -- that role is handlerRole for every other custom resource in the
    // domain (glossary, glossary term, ...) and must not carry cross-account trust. The bridge
    // role is only a PROJECT_OWNER of projects it has explicitly been granted (see below), not
    // of THIS project by default, so it must be granted ownership of this project too, once,
    // before any form type creation is attempted through it.
    //
    // The domain account is derived from domainConfig.ssmParamBase rather than taken as a
    // separate config property: a literal ARN's account IS the domain account (an SSM param
    // read cross-account is always addressed by the domain's own account), while a plain name
    // is read from this module's own account, so the domain is same-account by definition --
    // there's no way for the two to disagree. This also fixes the same bug for free in every
    // other construct built on this method (e.g. DataOps Project), but only against a
    // SageMaker (V2) domain whose associated-account stacks have been redeployed since this
    // change -- a DataZone (V1) domain never creates bridge roles, and a V2 domain that hasn't
    // been redeployed hasn't published formTypeBridgeRoleNameBase yet. Either case fails this
    // module's own deploy with a generic SSM "parameter not found" from
    // resolveFormTypeBridgeRoleNameBase() below, not a message naming the real cause.
    const domainAccountId = domainConfig.ssmParamBase.startsWith('arn:')
      ? Arn.split(domainConfig.ssmParamBase, ArnFormat.SLASH_RESOURCE_NAME).account
      : undefined;
    // this.account can be an unresolved CDK token when the stack has no explicit env.account.
    // The bridge role's name is derived from this.account
    // (SageMakerDomainConfig.formTypeBridgeRoleName rejects an unresolved token rather than
    // slicing its placeholder string into the role name), so that case must fail synth with a
    // clear message instead of either crashing on a raw exception or silently treating the
    // token as a real account id.
    const accountIsUnresolved = Token.isUnresolved(this.account);
    const declaresMetadataForms = Object.keys(projectProps.metadataForms || {}).length > 0;
    // Only an error when a bridge ARN would actually be built below -- a cross-account project
    // with no metadataForms never needs the bridge role, and previously synthed fine regardless
    // of whether this.account was resolved.
    if (domainAccountId && accountIsUnresolved && declaresMetadataForms) {
      Annotations.of(this).addError(
        `This project's domain lives in a different account ('${domainAccountId}', from ` +
          `domainConfigSSMParam), but this module's own deploy account is not resolved at synth time (no ` +
          `explicit 'account' in the stack's env). Set an explicit deploy account so the cross-account ` +
          `form-type bridge role can be named deterministically.`,
      );
    }
    const isCrossAccount = !!domainAccountId && !accountIsUnresolved && domainAccountId !== this.account;
    const assumeRoleArn =
      isCrossAccount && declaresMetadataForms
        ? `arn:${this.partition}:iam::${domainAccountId}:role/${SageMakerDomainConfig.formTypeBridgeRoleName(domainConfig.resolveFormTypeBridgeRoleNameBase(), this.account)}`
        : undefined;
    const formTypeOwnerMembership = assumeRoleArn
      ? project.addOwnerUser('domain-account-cr-form-type-owner', assumeRoleArn)
      : undefined;

    // Created before dataSources, since a data source's metadataForms reference these by name.
    const createdMetadataForms: { [formName: string]: DeclaredMetadataForm } = Object.fromEntries(
      Object.entries(projectProps.metadataForms || {}).map(([formName, formProps]) => {
        const formType = this.createMetadataForm(
          project,
          projectName,
          formName,
          formProps,
          createdGlossaries,
          glossaryKeyOwners,
          assumeRoleArn && formTypeOwnerMembership ? { assumeRoleArn, formTypeOwnerMembership } : undefined,
        );
        return [formName, { formType, props: formProps }];
      }),
    );

    this.createProjectDataResources({
      projectName,
      project,
      projectProps,
      declaredMetadataForms: createdMetadataForms,
    });

    return project;
  }

  /** Creates a project's connections, data sources and subscription targets, in that order. */
  private createProjectDataResources(options: CreateProjectDataResourcesOptions): void {
    const { projectName, project, projectProps, declaredMetadataForms } = options;
    this.checkProjectResourceNames(projectName, projectProps);
    // Created before dataSources and subscriptionTargets, which reference these by key.
    const declaredConnections = this.createConnections(projectName, project, projectProps.connections || {});

    const createdDataSources = Object.entries(projectProps.dataSources || {}).map(
      ([dataSourceName, dataSourceProps]) => {
        return this.createDataSource({
          projectName,
          project,
          dataSourceName,
          dataSourceProps,
          dataSourceDefaults: projectProps.dataSourceDefaults,
          declaredMetadataForms,
          declaredConnections,
        });
      },
    );
    console.debug(`Created ${createdDataSources.length} datasources`);

    this.createSubscriptionTargets({ projectName, project, projectProps, declaredConnections });
  }

  /**
   * Fails synth when two entries of the same resource type in a project would get the same name,
   * from a `nameOverride` or from MDAA naming (a `connections` entry and an `s3` data source with
   * the same key generate the same connection name).
   */
  private checkProjectResourceNames(projectName: string, projectProps: SageMakerProjectProps): void {
    const dataSources = Object.entries(projectProps.dataSources || {});
    const context = `Project '${projectName}'`;
    const named = (section: string, type: MdaaResourceType, maxLength?: number) => {
      const naming = this.props.naming.withResourceType(type);
      return ([key, props]: [string, { nameOverride?: string }]) => ({
        entry: `${section}.${key}`,
        name: props.nameOverride ?? naming.resourceName(key, maxLength),
      });
    };
    checkUniqueResourceNames(context, 'connection', [
      ...Object.entries(projectProps.connections || {}).map(
        named('connections', MdaaResourceType.DATAZONE_CONNECTION, 64),
      ),
      ...dataSources
        .filter(([, props]) => props.s3)
        .map(named('dataSources', MdaaResourceType.DATAZONE_CONNECTION, 64)),
    ]);
    checkUniqueResourceNames(
      context,
      'data source',
      dataSources
        .filter(([, props]) => !props.s3)
        .map(([key, props]) => ({
          entry: `dataSources.${key}`,
          name: props.nameOverride ?? generatedDataSourceName(this.props.naming, key),
        })),
    );
    checkUniqueResourceNames(
      context,
      'subscription target',
      Object.entries(projectProps.subscriptionTargets || {}).map(
        named('subscriptionTargets', MdaaResourceType.DATAZONE_SUBSCRIPTION_TARGET, 256),
      ),
    );
  }

  /** The data source's name: its `nameOverride` verbatim, or the generated name. */
  private dataSourceResourceName(
    projectName: string,
    dataSourceName: string,
    dataSourceProps: DataSourceProps,
  ): string {
    return dataZoneResourceName({
      resourceType: 'dataSource',
      context: `Data source '${dataSourceName}' in project '${projectName}'`,
      generatedName: generatedDataSourceName(this.props.naming, dataSourceName),
      nameOverride: dataSourceProps.nameOverride,
    });
  }

  /** Re-throws a construct's validation error prefixed with the project it belongs to. */
  private static withProjectContext<T>(projectName: string, build: () => T): T {
    try {
      return build();
    } catch (error) {
      const message = `Project '${projectName}': ${error instanceof Error ? error.message : String(error)}`;
      throw Object.assign(new Error(message), { cause: error });
    }
  }

  private createConnections(
    projectName: string,
    project: MdaaSageMakerProject,
    connections: { [name: string]: ProjectConnectionProps },
  ): ReadonlyMap<string, MdaaDatazoneRedshiftConnection> {
    return new Map(
      Object.entries(connections).map(([connectionName, connectionProps]) => {
        const connection = SagemakerProjectL3Construct.withProjectContext(
          projectName,
          () =>
            new MdaaDatazoneRedshiftConnection(project, `connection-${connectionName}`, {
              naming: this.props.naming,
              name: connectionName,
              nameOverride: connectionProps.nameOverride,
              description: connectionProps.description,
              domainIdentifier: project.project.attrDomainId,
              projectIdentifier: project.project.attrId,
              environmentIdentifier: project.toolingEnvId,
              redshift: connectionProps.redshift,
              accessRoleArn: this.resolveRoleArn(connectionProps.accessRole, `${projectName}-${connectionName}-access`),
              grantDecryptRoleArn: project.envUserArn,
            }),
        );
        project.publishConnectionId(connectionName, connection.connectionId);
        return [connectionName, connection];
      }),
    );
  }

  private static resolveConnection(
    context: string,
    declaredConnections: ReadonlyMap<string, MdaaDatazoneRedshiftConnection>,
    connectionName: string,
  ): MdaaDatazoneRedshiftConnection {
    const connection = declaredConnections.get(connectionName);
    if (!connection) {
      throw new Error(
        `${context} references connection '${connectionName}', which is not declared under this project's connections.`,
      );
    }
    return connection;
  }

  /** The locations each Redshift data source of the project imports from. */
  private static redshiftDataSourceLocations(
    dataSources: { [name: string]: DataSourceProps },
    declaredConnections: ReadonlyMap<string, MdaaDatazoneRedshiftConnection>,
  ): RedshiftLocation[] {
    return Object.entries(dataSources).flatMap(([dataSourceName, dataSourceProps]) => {
      const redshift = dataSourceProps.redshift;
      const connection = redshift ? declaredConnections.get(redshift.connection) : undefined;
      if (!redshift || !connection) {
        return [];
      }
      return (redshift.relationalFilters ?? [{}]).map(filter => ({
        owner: `data source '${dataSourceName}'`,
        connection,
        databaseName: filter.databaseName ?? connection.redshift.databaseName,
        schemaName: filter.schemaName,
      }));
    });
  }

  private createSubscriptionTargets(options: CreateSubscriptionTargetsOptions): void {
    const { projectName, project, projectProps, declaredConnections } = options;
    const dataSourceLocations = SagemakerProjectL3Construct.redshiftDataSourceLocations(
      projectProps.dataSources || {},
      declaredConnections,
    );
    const claimedLocations: RedshiftLocation[] = [];
    Object.entries(projectProps.subscriptionTargets || {}).forEach(([targetName, targetProps]) => {
      const context = `Subscription target '${targetName}' in project '${projectName}'`;
      const connection = SagemakerProjectL3Construct.resolveConnection(
        context,
        declaredConnections,
        targetProps.connection,
      );
      const location: RedshiftLocation = {
        owner: `subscription target '${targetName}'`,
        connection,
        databaseName: connection.redshift.databaseName,
        schemaName: targetProps.schemaName,
      };
      const overlap = [...dataSourceLocations, ...claimedLocations].find(other => locationCovers(other, location));
      if (overlap) {
        throw new Error(
          `${context}: schema '${targetProps.schemaName}' of database '${location.databaseName}' is also used by ` +
            `${overlap.owner}. Keep subscription schemas apart from the schemas the project's data sources import ` +
            '(a filter without schemaName covers every schema of its database), and use one target per schema.',
        );
      }
      claimedLocations.push(location);
      SagemakerProjectL3Construct.withProjectContext(
        projectName,
        () =>
          new MdaaDatazoneRedshiftSubscriptionTarget(project, `subscription-target-${targetName}`, {
            naming: this.props.naming,
            name: targetName,
            nameOverride: targetProps.nameOverride,
            domainIdentifier: project.project.attrDomainId,
            environmentIdentifier: project.toolingEnvId,
            connection,
            schemaName: targetProps.schemaName,
            applicableAssetTypes: targetProps.applicableAssetTypes,
            manageAccessRoleArn:
              this.resolveRoleArn(targetProps.manageAccessRole, `${projectName}-${targetName}-manage-access`) ??
              this.defaultManageAccessRoleArn(),
          }),
      );
    });
  }

  /** The ARN of a configured role reference, if one is set. */
  private resolveRoleArn(roleRef: MdaaRoleRef | undefined, refId: string): string | undefined {
    return roleRef ? this.props.roleHelper.resolveRoleRefWithRefId(roleRef, refId).arn() : undefined;
  }

  /**
   * The manage-access role `lakeformation-settings` publishes to SSM, which is also the role
   * MDAA's SMUS blueprint configurations use by default. Read only when a subscription target
   * needs it, so templates without one are unchanged.
   */
  private defaultManageAccessRoleArn(): string {
    return MdaaStringParameter.valueForStringParameter(
      this,
      LakeFormationSettingsL3Construct.DZ_MANAGE_ACCESS_ROLE_SSM_PATH,
    );
  }

  private createGlossary(
    project: MdaaSageMakerProject,
    glossaryName: string,
    glossaryProps: GlossaryProps,
  ): MdaaDatazoneGlossary {
    // Created via the domain custom-resource role, so wait for its PROJECT_OWNER membership. The map
    // key is the construct ID, so renaming a glossary key replaces the glossary.
    const glossary = new MdaaDatazoneGlossary(project, `glossary-${glossaryName}`, {
      naming: this.props.naming,
      domainIdentifier: project.project.attrDomainId,
      owningProjectIdentifier: project.project.attrId,
      glossaryName: glossaryName,
      terms: glossaryProps.terms || {},
      description: glossaryProps.description,
      status: glossaryProps.status,
      handlerRole: project.customResourceRole,
    });
    glossary.node.addDependency(project.crRoleProjectMembership);
    return glossary;
  }

  /** Flattens every declared term across a project's glossaries, keyed `"<glossaryName>.<termName>"`. */
  private static buildDeclaredTerms(glossaries: { [glossaryName: string]: GlossaryProps }): Map<string, DeclaredTerm> {
    const declaredTerms = new Map<string, DeclaredTerm>();
    Object.entries(glossaries).forEach(([glossaryName, glossaryProps]) => {
      Object.entries(glossaryProps.terms || {}).forEach(([termName, termProps]) => {
        declaredTerms.set(`${glossaryName}.${termName}`, { glossaryName, termName, termProps });
      });
    });
    return declaredTerms;
  }

  /** De-duplicates resolved `relatesTo` edges, preserving first-occurrence order. */
  private static dedupeEdges(edges: ResolvedEdge[]): ResolvedEdge[] {
    const seen = new Set<string>();
    return edges.filter(edge => {
      const key = 'targetKey' in edge ? `target:${edge.targetKey}` : `literal:${edge.literalId}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  /**
   * Resolves every declared term's `relatesTo` entries (bare `"<termName>"` for the same
   * glossary, `"<glossaryName>.<termName>"` for another glossary in this project, or a
   * literal pre-existing term ID otherwise - same convention as `resolveFieldGlossaryId`)
   * and wires one `MdaaDatazoneGlossaryTermRelations` per term that declares at least one,
   * depending on that term and every term it relates to so DataZone always sees the related
   * term(s) already exist.
   */
  private createTermRelations(
    project: MdaaSageMakerProject,
    createdGlossaries: { [glossaryName: string]: MdaaDatazoneGlossary },
    context: RelatesToContext,
  ): void {
    const { declaredTerms } = context;

    const edgesByTerm = new Map<string, ResolvedEdge[]>();
    declaredTerms.forEach((declared, sourceKey) => {
      const relatesTo = declared.termProps.relatesTo ?? [];
      const edges = relatesTo.map(ref => this.resolveRelatesToEntry(context, sourceKey, ref));
      edgesByTerm.set(sourceKey, SagemakerProjectL3Construct.dedupeEdges(edges));
    });

    this.detectRelatesToCycles(context.projectName, edgesByTerm);
    this.rejectExcessHasTypes(context.projectName, edgesByTerm);

    edgesByTerm.forEach((edges, sourceKey) => {
      if (edges.length === 0) {
        return;
      }
      // sourceKey is always a declaredTerms key: edgesByTerm was built from exactly those keys.
      const declared = declaredTerms.get(sourceKey) as DeclaredTerm;
      const sourceTerm = createdGlossaries[declared.glossaryName].terms[declared.termName];
      const relatedTermIds = edges.map(edge =>
        'literalId' in edge
          ? edge.literalId
          : this.termFor(createdGlossaries, declaredTerms, edge.targetKey).getAttString('termId'),
      );
      const relations = new MdaaDatazoneGlossaryTermRelations(project, `term-relations-${sourceKey}`, {
        naming: this.props.naming,
        domainIdentifier: project.project.attrDomainId,
        termId: sourceTerm.getAttString('termId'),
        relatedTermIds: relatedTermIds,
        handlerRole: project.customResourceRole,
      });
      relations.node.addDependency(sourceTerm);
      edges.forEach(edge => {
        if ('targetKey' in edge) {
          relations.node.addDependency(this.termFor(createdGlossaries, declaredTerms, edge.targetKey));
        }
      });
    });
  }

  private termFor(
    createdGlossaries: { [glossaryName: string]: MdaaDatazoneGlossary },
    declaredTerms: Map<string, DeclaredTerm>,
    key: string,
  ): CustomResource {
    const declared = declaredTerms.get(key);
    if (!declared) {
      throw new Error(`Internal error: term key '${key}' not found in declaredTerms`);
    }
    return createdGlossaries[declared.glossaryName].terms[declared.termName];
  }

  private resolveRelatesToEntry(context: RelatesToContext, sourceKey: string, ref: string): ResolvedEdge {
    const { projectName, glossaries, declaredTerms, glossaryKeyOwners } = context;
    // sourceKey is always a declaredTerms key: the only caller iterates declaredTerms itself.
    const declared = declaredTerms.get(sourceKey) as DeclaredTerm;

    const dotIndex = ref.indexOf('.');
    if (dotIndex === -1) {
      const candidateKey = `${declared.glossaryName}.${ref}`;
      if (declaredTerms.has(candidateKey)) {
        return { targetKey: candidateKey };
      }
      // A term of this name declared under a sibling glossary is almost always the fix for a
      // missing glossary-name prefix, so suggest it by name instead of a generic typo nudge.
      const siblingMatch = Array.from(declaredTerms.keys()).find(
        key => key !== candidateKey && key.endsWith(`.${ref}`),
      );
      Annotations.of(this).addWarning(
        `relatesTo '${ref}' on term '${sourceKey}' in project '${projectName}' does not match any term ` +
          'declared in this glossary.' +
          (siblingMatch
            ? ` Did you mean '${siblingMatch}'?`
            : ' If this is meant to reference one of them, check for a typo;') +
          ' Otherwise it is treated as a literal, pre-existing term ID.',
      );
      return { literalId: ref };
    }

    if (declaredTerms.has(ref)) {
      return { targetKey: ref };
    }
    const refGlossaryName = ref.slice(0, dotIndex);
    if (Object.prototype.hasOwnProperty.call(glossaries, refGlossaryName)) {
      throw new Error(
        `relatesTo '${ref}' on term '${sourceKey}' in project '${projectName}' references an undeclared ` +
          `term. Declare it under glossaries.${refGlossaryName}.terms, or use a literal, pre-existing ` +
          'term ID (which may not contain a period).',
      );
    }
    // DataZone term IDs never contain a period, so a dotted value whose glossary segment
    // isn't declared (in this or another project) can never be a valid literal term ID
    // either - unlike a bare entry, there's no literal-ID interpretation to fall back to.
    const otherOwner = glossaryKeyOwners.get(refGlossaryName);
    if (otherOwner && otherOwner !== projectName) {
      throw new Error(
        `relatesTo '${ref}' on term '${sourceKey}' in project '${projectName}' references a glossary ` +
          `declared by project '${otherOwner}'. A relatesTo reference only resolves within its declaring ` +
          `project; declare '${refGlossaryName}' under this project's glossaries, or use a literal, ` +
          'pre-existing term ID (which may not contain a period).',
      );
    }
    throw new Error(
      `relatesTo '${ref}' on term '${sourceKey}' in project '${projectName}' does not match any glossary ` +
        "declared under this project's glossaries, and DataZone term IDs may not contain a period. " +
        `Declare '${refGlossaryName}' under this project's glossaries, or use a literal, pre-existing term ` +
        'ID without a period.',
    );
  }

  private detectRelatesToCycles(projectName: string, edgesByTerm: Map<string, ResolvedEdge[]>): void {
    const graph = new Map<string, string[]>();
    edgesByTerm.forEach((edges, sourceKey) => {
      graph.set(
        sourceKey,
        edges.filter((e): e is { targetKey: string } => 'targetKey' in e).map(e => e.targetKey),
      );
    });

    const state = new Map<string, 'visiting' | 'done'>();
    const stack: string[] = [];

    const visit = (node: string): void => {
      if (state.get(node) === 'done') {
        return;
      }
      if (state.get(node) === 'visiting') {
        const cycleStart = stack.indexOf(node);
        const cycle = [...stack.slice(cycleStart), node];
        throw new Error(
          `Circular relatesTo reference in project '${projectName}': ${cycle.join(' -> ')}. A term cannot ` +
            "be both directly and indirectly 'a type of' itself; break the cycle in the glossary config.",
        );
      }
      state.set(node, 'visiting');
      stack.push(node);
      // Every targetKey is a declaredTerms key, and graph has an entry for every one of those.
      (graph.get(node) as string[]).forEach(visit);
      stack.pop();
      state.set(node, 'done');
    };

    Array.from(graph.keys()).forEach(visit);
  }

  /**
   * DataZone caps a term's `isA` at `MdaaDatazoneGlossary.MAX_RELATES_TO`, but relationships
   * are bidirectional (SageMaker Unified Studio shows the inverse "Has Types" automatically),
   * so the same cap applies to how many *other* declared terms may name one term in their own
   * `relatesTo`. A literal, pre-existing term ID target can't be counted here (it isn't a
   * declared term), so this only catches the declared-term case.
   */
  private rejectExcessHasTypes(projectName: string, edgesByTerm: Map<string, ResolvedEdge[]>): void {
    const sourcesByTarget = new Map<string, Set<string>>();
    edgesByTerm.forEach((edges, sourceKey) => {
      edges.forEach(edge => {
        if ('targetKey' in edge) {
          const sources = sourcesByTarget.get(edge.targetKey) ?? new Set<string>();
          sourcesByTarget.set(edge.targetKey, sources.add(sourceKey));
        }
      });
    });
    sourcesByTarget.forEach((sources, targetKey) => {
      if (sources.size > MdaaDatazoneGlossary.MAX_RELATES_TO) {
        throw new Error(
          `Term '${targetKey}' in project '${projectName}' is named in the relatesTo of ${sources.size} terms; ` +
            `DataZone allows at most ${MdaaDatazoneGlossary.MAX_RELATES_TO} "Has Types" relationships per term.`,
        );
      }
    });
  }

  private createMetadataForm(
    project: MdaaSageMakerProject,
    projectName: string,
    formName: string,
    formProps: MetadataFormProps,
    glossaries: { [glossaryName: string]: MdaaDatazoneGlossary },
    glossaryKeyOwners: Map<string, string>,
    crossAccountContext: { assumeRoleArn: string; formTypeOwnerMembership: CfnProjectMembership } | undefined,
  ): MdaaDatazoneFormType {
    const assumeRoleArn = crossAccountContext?.assumeRoleArn;
    const formTypeOwnerMembership = crossAccountContext?.formTypeOwnerMembership;
    const termDependencies: CustomResource[] = [];
    const fields = Object.fromEntries(
      Object.entries(formProps.fields).map(([fieldName, fieldProps]) => {
        const { fieldProps: resolvedFieldProps, termDependency } = this.resolveFieldGlossaryId(
          projectName,
          formName,
          fieldName,
          fieldProps,
          glossaries,
          glossaryKeyOwners,
        );
        if (termDependency) {
          termDependencies.push(termDependency);
        }
        return [fieldName, resolvedFieldProps];
      }),
    );

    // Created via the domain custom-resource role, so wait for its PROJECT_OWNER membership. The map
    // key is the construct ID, so renaming a form key replaces the form type.
    const form = new MdaaDatazoneFormType(project, `form-${formName}`, {
      naming: this.props.naming,
      domainIdentifier: project.project.attrDomainId,
      owningProjectIdentifier: project.project.attrId,
      formName: formName,
      fields: fields,
      description: formProps.description,
      status: formProps.status,
      handlerRole: project.customResourceRole,
      assumeRoleArn,
    });
    form.node.addDependency(project.crRoleProjectMembership);
    // Cross-account only (assumeRoleArn set): wait for the domain account's custom-resource
    // role to actually be a PROJECT_OWNER of THIS project -- see createSageMakerProject.
    if (formTypeOwnerMembership) {
      form.node.addDependency(formTypeOwnerMembership);
    }
    // Any field referencing a declared glossary term must wait for that term to exist, since
    // CreateFormType embeds the glossary's deploy-time-resolved ID in the Smithy model it
    // submits, and the named term is required to exist for that reference to be valid.
    termDependencies.forEach(term => form.node.addDependency(term));
    return form;
  }

  /**
   * Resolves a field's `glossaryId` when it references a declared glossary as
   * `"<glossaryName>"`, or a declared glossary term as `"<glossaryName>.<termName>"`, to
   * that glossary's deploy-time ID. DataZone's `@amazon.datazone#glossaryterm("<id>")`
   * trait takes the glossary's ID (the field accepts any term from that glossary as its
   * value), not a specific term's ID. When a term name is given, that term is still
   * required to exist and is depended on, so the field isn't usable before it's created.
   * A plain ID matching no declared glossary (no literal '.', which DataZone IDs never
   * contain, and which declared glossary/term names may not contain either, enforced by
   * `MdaaDatazoneGlossary.validate`) is passed through unchanged, for backward compatibility
   * with pre-existing, manually-created glossaries - unless it matches a key declared by a
   * *different* project, which is rejected: a glossaryId reference only resolves within its
   * declaring project, so that would otherwise silently fall through as if it were a literal,
   * pre-existing ID.
   */
  private resolveFieldGlossaryId(
    projectName: string,
    formName: string,
    fieldName: string,
    fieldProps: FormFieldProps,
    glossaries: { [glossaryName: string]: MdaaDatazoneGlossary },
    glossaryKeyOwners: Map<string, string>,
  ): { fieldProps: FormFieldProps; termDependency?: CustomResource } {
    const glossaryId = fieldProps.glossaryId;
    if (glossaryId === undefined) {
      return { fieldProps };
    }

    const dotIndex = glossaryId.indexOf('.');
    if (dotIndex === -1) {
      if (!Object.prototype.hasOwnProperty.call(glossaries, glossaryId)) {
        const otherOwner = glossaryKeyOwners.get(glossaryId);
        if (otherOwner && otherOwner !== projectName) {
          throw new Error(
            `glossaryId '${glossaryId}' on field '${formName}.${fieldName}' in project '${projectName}' ` +
              `references a glossary declared by project '${otherOwner}'. A glossaryId reference only ` +
              `resolves within its declaring project; declare '${glossaryId}' under this project's ` +
              'glossaries, or use a literal, pre-existing glossary ID (which may not contain a period).',
          );
        }
        if (Object.keys(glossaries).length > 0) {
          // This project declares glossaries, but this bare value matches none of them (and
          // none declared elsewhere): likely a typo, though it could also be a literal,
          // pre-existing glossary ID, so warn instead of failing synth.
          Annotations.of(this).addWarning(
            `glossaryId '${glossaryId}' on field '${formName}.${fieldName}' in project '${projectName}' ` +
              "does not match any glossary declared under this project's glossaries. If this is meant to " +
              'reference one of them, check for a typo; otherwise it is treated as a literal, ' +
              'pre-existing glossary ID.',
          );
        }
        // A literal, pre-existing glossary ID; nothing declared to resolve or depend on.
        return { fieldProps };
      }
      return {
        fieldProps: { ...fieldProps, glossaryId: glossaries[glossaryId].glossary.getAttString('glossaryId') },
      };
    }

    const glossaryName = glossaryId.slice(0, dotIndex);
    const termName = glossaryId.slice(dotIndex + 1);
    const glossary = Object.prototype.hasOwnProperty.call(glossaries, glossaryName)
      ? glossaries[glossaryName]
      : undefined;
    const term =
      glossary && Object.prototype.hasOwnProperty.call(glossary.terms, termName) ? glossary.terms[termName] : undefined;
    if (!glossary || !term) {
      throw new Error(
        `glossaryId '${glossaryId}' on field '${formName}.${fieldName}' references an undeclared ` +
          `glossary term. Declare it under glossaries.${glossaryName}.terms.${termName}, or use a literal, ` +
          'pre-existing glossary ID (which may not contain a period).',
      );
    }
    return {
      fieldProps: { ...fieldProps, glossaryId: glossary.glossary.getAttString('glossaryId') },
      termDependency: term,
    };
  }

  private createDataSource(options: CreateDataSourceOptions) {
    const { projectName, project, dataSourceName, dataSourceProps, dataSourceDefaults, declaredMetadataForms } =
      options;
    const kinds = [dataSourceProps.databaseName, dataSourceProps.s3, dataSourceProps.redshift].filter(Boolean);
    if (kinds.length !== 1) {
      throw new Error(`Data source '${dataSourceName}': specify exactly one of 'databaseName', 's3' or 'redshift'`);
    }
    if (dataSourceProps.s3) {
      this.rejectGlueOnlyFieldsOnS3DataSource(dataSourceName, dataSourceProps);
      const s3Props = dataSourceProps.s3;
      return SagemakerProjectL3Construct.withProjectContext(projectName, () =>
        this.createS3Connection(options, s3Props),
      );
    }
    if (dataSourceProps.redshift) {
      return this.createRedshiftDataSource(options, dataSourceProps.redshift);
    }
    const databaseName = dataSourceProps.databaseName as string;
    const resolved = resolveDataSourceDefaults(dataSourceDefaults, dataSourceProps);
    const assetFormsInput = this.resolveDataSourceMetadataForms({
      projectName,
      dataSourceName,
      formRefs: dataSourceProps.metadataForms,
      declaredForms: declaredMetadataForms,
    });
    const datasourceProps = this.buildGlueDataSourceCfnProps(
      project,
      this.dataSourceResourceName(projectName, dataSourceName, dataSourceProps),
      databaseName,
      resolved,
      assetFormsInput,
    );
    const datasource = new CfnDataSource(project, `${dataSourceName}-datazone-datasource`, datasourceProps);
    this.grantDataSourceDatabaseReadAccess(datasource, projectName, project, databaseName);
    return { dataSourceName: dataSourceName, dataSource: datasource, props: dataSourceProps };
  }

  /**
   * An `s3` entry's resource (`AWS::DataZone::Connection`) has no equivalent properties for
   * Glue-only fields, so a field set directly on the entry itself is almost certainly a
   * misconfiguration rather than a deliberate no-op. A value the entry inherits from the
   * project's `dataSourceDefaults` is not flagged here: that's a project-level default
   * applying across heterogeneous data sources, not a mistake in this entry.
   */
  private rejectGlueOnlyFieldsOnS3DataSource(dataSourceName: string, dataSourceProps: DataSourceProps): void {
    const setFields = NON_S3_DATASOURCE_FIELDS.filter(field => dataSourceProps[field] !== undefined);
    if (setFields.length > 0) {
      throw new Error(
        `Data source '${dataSourceName}': [${setFields.join(', ')}] only apply to Glue ('databaseName') and ` +
          "Redshift ('redshift') data sources and cannot be set on an 's3' entry.",
      );
    }
  }

  private createRedshiftDataSource(options: CreateDataSourceOptions, redshiftProps: RedshiftDataSourceProps) {
    const { projectName, project, dataSourceName, dataSourceProps, dataSourceDefaults, declaredMetadataForms } =
      options;
    const context = `Data source '${dataSourceName}' in project '${projectName}'`;
    const unsupported = NON_REDSHIFT_DATASOURCE_FIELDS.filter(field => dataSourceProps[field] !== undefined);
    if (unsupported.length > 0) {
      throw new Error(
        `${context}: [${unsupported.join(', ')}] only apply to Glue data sources and cannot be set on a 'redshift' entry.`,
      );
    }
    const connection = SagemakerProjectL3Construct.resolveConnection(
      context,
      options.declaredConnections,
      redshiftProps.connection,
    );
    const resolved = resolveDataSourceDefaults(dataSourceDefaults, dataSourceProps);
    const assetFormsInput = this.resolveDataSourceMetadataForms({
      projectName,
      dataSourceName,
      formRefs: dataSourceProps.metadataForms,
      declaredForms: declaredMetadataForms,
    });
    const datasource = new CfnDataSource(project, `${dataSourceName}-datazone-datasource`, {
      domainIdentifier: project.project.attrDomainId,
      // The connection supplies the warehouse, database and credentials, so no environmentIdentifier,
      // redshiftCredentialConfiguration or redshiftStorage.
      connectionIdentifier: connection.connectionId,
      name: this.dataSourceResourceName(projectName, dataSourceName, dataSourceProps),
      projectIdentifier: project.project.attrId,
      type: 'REDSHIFT',
      publishOnImport: resolved.publishOnImport,
      enableSetting: resolved.enableSetting,
      schedule: resolved.schedule,
      recommendation: resolved.recommendation,
      assetFormsInput: assetFormsInput.length > 0 ? assetFormsInput : undefined,
      configuration: {
        redshiftRunConfiguration: {
          relationalFilterConfigurations: SagemakerProjectL3Construct.buildRedshiftRelationalFilters({
            context,
            connection,
            filters: redshiftProps.relationalFilters,
            defaultFilterExpressions: resolved.filterExpressions,
          }),
        },
      },
    });
    // DataZone reads the connection's secret, as the project's user role, when it creates the data
    // source, so the connection's secretKmsKeyArn grant must exist first.
    datasource.node.addDependency(connection);
    return { dataSourceName: dataSourceName, dataSource: datasource, props: dataSourceProps };
  }

  private static buildRedshiftRelationalFilters(
    options: BuildRedshiftRelationalFiltersOptions,
  ): CfnDataSource.RelationalFilterConfigurationProperty[] {
    const { context, connection, filters, defaultFilterExpressions } = options;
    if (filters?.length === 0) {
      throw new Error(
        `${context}: 'redshift.relationalFilters' must not be empty when set; omit it to import every schema.`,
      );
    }
    const connectionDatabase = connection.redshift.databaseName;
    return (filters ?? [{}]).map(filter => {
      const databaseName = filter.databaseName ?? connectionDatabase;
      checkRelationalFilterSchema(context, filter.schemaName);
      const sameDatabase = sameRedshiftIdentifier(databaseName, connectionDatabase);
      if (!sameDatabase && !isUnresolvedAtSynth(databaseName) && !isUnresolvedAtSynth(connectionDatabase)) {
        throw new Error(
          `${context}: relationalFilters databaseName '${databaseName}' does not match its connection's ` +
            `databaseName '${connectionDatabase}'; DataZone only imports from the connection's database.`,
        );
      }
      return {
        // A name differing only in case is the same Redshift database; DataZone matches the
        // connection's spelling.
        databaseName: sameDatabase ? connectionDatabase : databaseName,
        schemaName: filter.schemaName,
        // DataSourceFilterExpressionProps mirrors FilterExpressionProperty 1:1.
        filterExpressions: filter.filterExpressions ?? defaultFilterExpressions,
      };
    });
  }

  private buildGlueDataSourceCfnProps(
    project: MdaaSageMakerProject,
    resourceName: string,
    databaseName: string,
    resolved: DataSourceDefaultsProps,
    assetFormsInput: CfnDataSource.FormInputProperty[],
  ): CfnDataSourceProps {
    return {
      domainIdentifier: project.project.attrDomainId,
      connectionIdentifier: project.glueConnectionId, //Need to pass glue connection id for SMUS projects
      name: resourceName,
      projectIdentifier: project.project.attrId,
      type: 'glue',
      publishOnImport: resolved.publishOnImport,
      enableSetting: resolved.enableSetting,
      schedule: resolved.schedule,
      recommendation: resolved.recommendation,
      assetFormsInput: assetFormsInput.length > 0 ? assetFormsInput : undefined,
      configuration: {
        glueRunConfiguration: {
          autoImportDataQualityResult: resolved.autoImportDataQualityResult ?? true,
          relationalFilterConfigurations: [
            {
              databaseName: databaseName,
              // DataSourceFilterExpressionProps mirrors FilterExpressionProperty 1:1.
              filterExpressions: resolved.filterExpressions,
            },
          ],
        },
      },
    };
  }

  private grantDataSourceDatabaseReadAccess(
    datasource: CfnDataSource,
    projectName: string,
    project: MdaaSageMakerProject,
    databaseName: string,
  ): void {
    const grantProps: GrantProps = {
      database: databaseName,
      databasePermissions: LakeFormationAccessControlL3Construct.DATABASE_READ_PERMISSIONS,
      databaseGrantablePermissions: LakeFormationAccessControlL3Construct.DATABASE_READ_PERMISSIONS,
      principals: {
        'datazone-user': {
          role: {
            refId: `datazone-user-${projectName}`,
            arn: project.envUserArn,
          },
        },
      },
      tablePermissions: LakeFormationAccessControlL3Construct.TABLE_READ_PERMISSIONS,
      tableGrantablePermissions: LakeFormationAccessControlL3Construct.TABLE_READ_PERMISSIONS,
    };
    const lakeFormationProps: LakeFormationAccessControlL3ConstructProps = {
      grants: { 'datasource-usr-access': grantProps },
      ...this.props,
    };
    new LakeFormationAccessControlL3Construct(datasource, 'lf-permissions', lakeFormationProps);
  }

  /**
   * Resolves a data source's `metadataForms` references to `AssetFormsInput` entries.
   * Each key must match a form declared under the project's `metadataForms` (created
   * before data sources specifically so this can resolve), since DataZone's
   * `typeIdentifier` for a custom form type is just its name, and `typeRevision` is
   * only known once the form type's custom resource has run. Also validates `status` and
   * `content` against the declared form, since DataZone only enforces those at deploy
   * time or when the data source runs.
   */
  private resolveDataSourceMetadataForms(
    options: ResolveDataSourceMetadataFormsOptions,
  ): CfnDataSource.FormInputProperty[] {
    const { projectName, dataSourceName, formRefs, declaredForms } = options;
    const entries = Object.entries(formRefs || {});
    if (entries.length > SagemakerProjectL3Construct.MAX_METADATA_FORMS_PER_DATASOURCE) {
      throw new Error(
        `Data source '${dataSourceName}' in project '${projectName}' declares ${entries.length} metadataForms, ` +
          `which exceeds the maximum of ${SagemakerProjectL3Construct.MAX_METADATA_FORMS_PER_DATASOURCE} ` +
          'AssetFormsInput entries DataZone allows per data source.',
      );
    }
    return entries.map(([formName, formProps]) => {
      const context = `Data source '${dataSourceName}' in project '${projectName}': metadataForms.'${formName}'`;
      const declared = Object.prototype.hasOwnProperty.call(declaredForms, formName)
        ? declaredForms[formName]
        : undefined;
      if (!declared) {
        throw new Error(`${context} is not declared under this project's metadataForms.`);
      }
      if (declared.props.status === 'DISABLED') {
        throw new Error(`${context} references a DISABLED form, which is retained but not attachable.`);
      }
      this.validateMetadataFormContent(context, declared.props, formProps.content);
      return {
        formName: formName,
        typeIdentifier: formName,
        typeRevision: declared.formType.formType.getAttString('revision'),
        ...(formProps.content ? { content: formProps.content } : {}),
      };
    });
  }

  /**
   * Validates a `metadataForms` reference's `content` at synth time against the form it
   * declares: `content`, if set, must be a JSON object naming only fields the form
   * declares, and every field the form declares `required: true` must be present
   * (whether supplied via `content` or omitted entirely). Skipped for a deploy-time
   * value, e.g. a `content` built from an `ssm-org:` reference, since its value isn't
   * known until deploy.
   */
  private validateMetadataFormContent(
    context: string,
    declaredForm: MetadataFormProps,
    content: string | undefined,
  ): void {
    if (content !== undefined && Token.isUnresolved(content)) {
      return;
    }
    let parsedContent: Record<string, unknown> = {};
    if (content !== undefined) {
      try {
        parsedContent = JSON.parse(content);
      } catch {
        throw new Error(`${context} content is not valid JSON.`);
      }
      if (typeof parsedContent !== 'object' || parsedContent === null || Array.isArray(parsedContent)) {
        throw new Error(`${context} content must be a JSON object.`);
      }
      const undeclaredFields = Object.keys(parsedContent).filter(
        fieldName => !Object.prototype.hasOwnProperty.call(declaredForm.fields, fieldName),
      );
      if (undeclaredFields.length > 0) {
        throw new Error(
          `${context} content references field(s) [${undeclaredFields.join(', ')}] the form does not declare.`,
        );
      }
    }
    const missingRequiredFields = Object.entries(declaredForm.fields)
      .filter(([, fieldProps]) => fieldProps.required)
      .map(([fieldName]) => fieldName)
      .filter(fieldName => parsedContent[fieldName] === undefined || parsedContent[fieldName] === null);
    if (missingRequiredFields.length > 0) {
      throw new Error(`${context} content is missing required field(s) [${missingRequiredFields.join(', ')}].`);
    }
  }

  private createS3Connection(options: CreateDataSourceOptions, s3Props: S3DataSourceProps) {
    const { project, dataSourceName, dataSourceProps } = options;
    const connectionProps: MdaaDatazoneS3ConnectionProps = {
      naming: this.props.naming,
      name: dataSourceName,
      nameOverride: dataSourceProps.nameOverride,
      domainIdentifier: project.project.attrDomainId,
      projectIdentifier: project.project.attrId,
      environmentIdentifier: project.toolingEnvId,
      bucketName: s3Props.bucketName,
      prefix: s3Props.prefix,
      registerS3AccessGrantLocation: s3Props.registerS3AccessGrantLocation,
      s3AccessGrantLocationId: s3Props.s3AccessGrantLocationId,
      grantReadRoleArn: project.envUserArn,
    };
    const connection = new MdaaDatazoneS3Connection(project, `${dataSourceName}-s3-connection`, connectionProps);
    return { dataSourceName: dataSourceName, dataSource: connection.connection, props: { s3: s3Props } };
  }

  private createProjectProfile(
    scope: Construct,
    profileName: string,
    profileProps: ProjectProfileProps,
    domainConfig: DomainConfig,
    projectProfileEnvironmentsTemplates?: { [name: string]: NamedProfileEnvironmentConfigs },
  ): CfnProjectProfile {
    // Resolve environment template if specified
    const templateEnvs =
      profileProps.environmentsTemplate && projectProfileEnvironmentsTemplates
        ? projectProfileEnvironmentsTemplates[profileProps.environmentsTemplate]
        : undefined;
    if (profileProps.environmentsTemplate && !templateEnvs) {
      throw new Error(
        `Environment template ${profileProps.environmentsTemplate} not found in projectProfileEnvironmentsTemplates`,
      );
    }

    // Merge template and profile environments, then separate reserved (Tooling/DataLake) from custom
    const allEnvs = { ...templateEnvs, ...profileProps.environments };
    const { Tooling: userTooling, DataLake: userDataLake, ...otherEnvs } = allEnvs;
    this.warnIgnoredReservedEnvSettings(`projectProfiles.${profileName}.environments`, profileProps.environments);

    // Build environment configurations for custom (non-reserved) environments
    const envConfigs: CfnProjectProfile.EnvironmentConfigurationProperty[] = Object.entries(otherEnvs).map(
      ([envName, envProps]) => {
        const blueprintName = envName;
        const blueprintId = domainConfig.getBlueprintId(blueprintName);
        if (!blueprintId) {
          throw new Error(`Environment blueprint ${blueprintName} not found in enabledManagedBlueprints`);
        }

        const overrides = Object.entries(envProps.parameters?.overrides || {}).map(([paramName, paramProps]) => {
          return {
            ...paramProps,
            name: paramName,
          };
        });

        const configParameters: CfnProjectProfile.EnvironmentConfigurationParametersDetailsProperty = {
          ...envProps.parameters,
          parameterOverrides: [...overrides, ...getParamComplianceOverrides(blueprintName)],
        };
        const envConfig: CfnProjectProfile.EnvironmentConfigurationProperty = {
          awsRegion: { regionName: profileProps.region ?? this.region },
          awsAccount: {
            awsAccountId: profileProps.account ?? this.account,
          },
          configurationParameters: configParameters,
          name: envName,
          environmentBlueprintId: blueprintId,
          deploymentMode: envProps.deploymentMode,
          deploymentOrder: envProps.deploymentOrder,
        };
        return envConfig;
      },
    );

    // Merge user-supplied Tooling overrides with compliance overrides (compliance takes precedence)
    const toolingUserOverrides = Object.entries(userTooling?.parameters?.overrides || {}).map(
      ([paramName, paramProps]) => ({ ...paramProps, name: paramName }),
    );
    const toolingOverrides = [...toolingUserOverrides, ...getParamComplianceOverrides('Tooling')];

    // Create required Tooling environment configuration
    const toolingEnvConfig: CfnProjectProfile.EnvironmentConfigurationProperty = {
      awsRegion: { regionName: profileProps.region ?? this.region },
      awsAccount: {
        awsAccountId: profileProps.account ?? this.account,
      },
      environmentBlueprintId: domainConfig.getBlueprintId('Tooling'),
      name: 'Tooling',
      deploymentMode: SagemakerProjectL3Construct.TOOLING_DEPLOYMENT_MODE,
      deploymentOrder: SagemakerProjectL3Construct.TOOLING_DEPLOYMENT_ORDER,
      configurationParameters: {
        parameterOverrides: toolingOverrides,
      },
    };

    // Merge user-supplied DataLake overrides with compliance overrides (compliance takes precedence)
    const datalakeUserOverrides = Object.entries(userDataLake?.parameters?.overrides || {}).map(
      ([paramName, paramProps]) => ({ ...paramProps, name: paramName }),
    );
    const datalakeOverrides = [...datalakeUserOverrides, ...getParamComplianceOverrides('DataLake')];

    // Create required DataLake environment configuration
    const datalakeEnvConfig: CfnProjectProfile.EnvironmentConfigurationProperty = {
      awsRegion: { regionName: profileProps.region ?? this.region },
      awsAccount: {
        awsAccountId: profileProps.account ?? this.account,
      },
      environmentBlueprintId: domainConfig.getBlueprintId('DataLake'),
      name: 'DataLake',
      deploymentMode: userDataLake?.deploymentMode ?? 'ON_CREATE',
      deploymentOrder: SagemakerProjectL3Construct.DATALAKE_DEPLOYMENT_ORDER,
      configurationParameters: {
        parameterOverrides: datalakeOverrides,
      },
    };

    // Resolve domain unit ID if specified
    const domainUnitId = profileProps.domainUnit ? domainConfig.getDomainUnitId(profileProps.domainUnit) : undefined;
    if (profileProps.domainUnit && !domainUnitId) {
      throw new Error(`Domain unit ${profileProps.domainUnit} not found in domain config`);
    }

    // Create project profile with all environment configurations
    return new CfnProjectProfile(scope, profileName, {
      domainIdentifier: domainConfig.domainId,
      domainUnitIdentifier: domainUnitId,
      name: profileName,
      environmentConfigurations: [toolingEnvConfig, datalakeEnvConfig, ...envConfigs],
      status: 'ENABLED',
    });
  }

  /**
   * Warns about each setting on the reserved Tooling and DataLake environments that
   * createProjectProfile replaces with a fixed value. A warning rather than an error, so
   * configs that already carry these no-op values keep deploying.
   *
   * @param configPath Config path of the environments map, used to name the ignored setting
   * @param envs A profile's own environments, or an environments template
   */
  private warnIgnoredReservedEnvSettings(configPath: string, envs: NamedProfileEnvironmentConfigs | undefined): void {
    const reservedSettings = [
      {
        envName: 'Tooling',
        field: 'deploymentMode',
        value: envs?.Tooling?.deploymentMode,
        fixed: SagemakerProjectL3Construct.TOOLING_DEPLOYMENT_MODE,
      },
      {
        envName: 'Tooling',
        field: 'deploymentOrder',
        value: envs?.Tooling?.deploymentOrder,
        fixed: SagemakerProjectL3Construct.TOOLING_DEPLOYMENT_ORDER,
      },
      {
        envName: 'DataLake',
        field: 'deploymentOrder',
        value: envs?.DataLake?.deploymentOrder,
        fixed: SagemakerProjectL3Construct.DATALAKE_DEPLOYMENT_ORDER,
      },
    ];
    reservedSettings
      .filter(({ value, fixed }) => value !== undefined && value !== fixed)
      .forEach(({ envName, field, value, fixed }) => {
        const settingPath = `${configPath}.${envName}.${field}`;
        Annotations.of(this).addWarningV2(
          `@aws-mdaa/sagemaker-project-l3-construct:reservedEnvSettingIgnored:${settingPath}`,
          `${settingPath} '${value}' is ignored. The ${envName} environment always uses ${field} '${fixed}'.`,
        );
      });
  }
}
