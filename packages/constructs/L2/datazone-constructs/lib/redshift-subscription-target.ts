/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps } from '@aws-mdaa/construct';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { Stack } from 'aws-cdk-lib';
import { CfnSubscriptionTarget } from 'aws-cdk-lib/aws-datazone';
import { Construct } from 'constructs';
import { MdaaDatazoneRedshiftConnection } from './redshift-connection';
import { dataZoneResourceName, isUnresolvedAtSynth } from './utils';

/** Properties for `MdaaDatazoneRedshiftSubscriptionTarget`. */
export interface MdaaDatazoneRedshiftSubscriptionTargetProps extends MdaaConstructProps {
  /** Name used to generate the subscription target's resource name. */
  readonly name: string;
  /** Subscription target name to use verbatim instead of the generated one. Changing it renames the target in place. */
  readonly nameOverride?: string;
  /** DataZone domain ID in which the subscription target is created. */
  readonly domainIdentifier: string;
  /** ID of the subscribing project's Tooling environment. */
  readonly environmentIdentifier: string;
  /**
   * Redshift connection supplying the workgroup or cluster, the database and the secret. Must
   * authenticate with `secret`, since the subscription target's form takes the secret ARN.
   */
  readonly connection: MdaaDatazoneRedshiftConnection;
  /** Schema in the connection's database where subscribed tables are materialized as views. */
  readonly schemaName: string;
  /** ARN of the role DataZone assumes to fulfill subscriptions into this target. */
  readonly manageAccessRoleArn: string;
  /**
   * Asset types this target accepts.
   *
   * @default ['RedshiftTableAssetType', 'RedshiftViewAssetType']
   */
  readonly applicableAssetTypes?: string[];
}

/**
 * A construct which creates a DataZone subscription target that materializes approved
 * subscriptions to Redshift tables and views as views in one schema of a subscribing project's
 * own Redshift. The target uses the Serverless type and form when the connection points at a
 * workgroup, and the provisioned-cluster ones otherwise, and authorizes the project's Tooling
 * environment (`datazone_env_<environmentId>`).
 */
export class MdaaDatazoneRedshiftSubscriptionTarget extends Construct {
  /** Asset types accepted when `applicableAssetTypes` is omitted. */
  public static readonly DEFAULT_ASSET_TYPES: string[] = ['RedshiftTableAssetType', 'RedshiftViewAssetType'];
  /**
   * Provider used by SageMaker Unified Studio subscription targets. The DataZone user guide
   * documents `Amazon DataZone` for DataZone (non-SMUS) environments.
   */
  public static readonly PROVIDER = 'Amazon SageMaker';

  public readonly subscriptionTarget: CfnSubscriptionTarget;

  constructor(scope: Construct, id: string, props: MdaaDatazoneRedshiftSubscriptionTargetProps) {
    super(scope, id);
    const context = `Redshift subscription target '${props.name}'`;
    const connection = props.connection;
    const secretArn = connection.redshift.authentication.secretArn;
    if (connection.authenticationType !== 'secret' || secretArn === undefined) {
      throw new Error(
        `${context}: its connection uses 'authentication.type: ${connection.authenticationType}', but a ` +
          "subscription target needs the connection's secret; use a connection with 'authentication.type: secret'.",
      );
    }
    if (!isUnresolvedAtSynth(props.schemaName) && props.schemaName.trim() === '') {
      throw new Error(`${context}: 'schemaName' must not be empty.`);
    }
    if (props.applicableAssetTypes?.length === 0) {
      throw new Error(`${context}: 'applicableAssetTypes' must not be empty when set.`);
    }

    const workgroupName = connection.redshift.workgroupName;
    const formContent = {
      databaseName: connection.redshift.databaseName,
      schemaName: props.schemaName,
      secretManagerArn: secretArn,
      ...(workgroupName ? { workgroupName } : { clusterIdentifier: connection.redshift.clusterName }),
    };
    this.subscriptionTarget = new CfnSubscriptionTarget(this, 'subscription-target', {
      domainIdentifier: props.domainIdentifier,
      environmentIdentifier: props.environmentIdentifier,
      name: dataZoneResourceName({
        resourceType: 'subscriptionTarget',
        context,
        generatedName: props.naming
          .withResourceType(MdaaResourceType.DATAZONE_SUBSCRIPTION_TARGET)
          .resourceName(props.name, 256),
        nameOverride: props.nameOverride,
      }),
      provider: MdaaDatazoneRedshiftSubscriptionTarget.PROVIDER,
      type: workgroupName ? 'RedshiftServerlessSubscriptionTargetType' : 'RedshiftSubscriptionTargetType',
      applicableAssetTypes: props.applicableAssetTypes ?? MdaaDatazoneRedshiftSubscriptionTarget.DEFAULT_ASSET_TYPES,
      authorizedPrincipals: [`datazone_env_${props.environmentIdentifier}`],
      // The CreateSubscriptionTarget API requires a manage-access role even though CloudFormation marks it optional.
      manageAccessRole: props.manageAccessRoleArn,
      subscriptionTargetConfig: [
        {
          formName: workgroupName
            ? 'RedshiftServerlessSubscriptionTargetConfigForm'
            : 'RedshiftSubscriptionTargetConfigForm',
          content: Stack.of(this).toJsonString(formContent),
        },
      ],
    });
  }
}
