/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { IMdaaResourceNaming, MdaaResourceType } from '@aws-mdaa/naming';
import { Token } from 'aws-cdk-lib';
import { PolicyPrincipal } from './authorization';

export function validatePrincipal(principal: PolicyPrincipal) {
  if (Object.keys(principal).length != 1) {
    throw new Error(
      `Invalid principal configuration: must specify exactly one of allUsersGrantFilter, userName, userIdentifier, groupName, groupIdentifier or accountName`,
    );
  }
}

export function resolveCrossAccountProvisioningRole(
  provisioningRole: MdaaRoleRef,
  account: string,
  partition: string,
): string {
  if (provisioningRole.arn) {
    return provisioningRole.arn;
  } else if (provisioningRole.name) {
    return `arn:${partition}:iam::${account}:role/${provisioningRole.name}`;
  }
  throw new Error('Associated account provisioningRole must have either arn or name defined');
}

/** Prefix of the placeholder CDK returns for an SSM lookup (`@mdaaLookupSSMValues`) not yet in context. */
const SSM_LOOKUP_PLACEHOLDER_PREFIX = 'dummy-value-for-';

/**
 * Whether a value is unknown at synth time, so its format cannot be checked: an unresolved CDK token
 * (what a `{{resolve:ssm:...}}` config value becomes), a CloudFormation dynamic reference
 * (`{{resolve:...}}`, which `ssm:`, `ssm-org:`, `ssm-domain:` and `ssm-env:` config references
 * become), or CDK's placeholder for an SSM lookup whose value is not in context yet. Rejecting the
 * placeholder would fail the first synth pass and so stop the lookup from ever running.
 */
export function isUnresolvedAtSynth(value: string): boolean {
  return Token.isUnresolved(value) || value.includes('{{resolve:') || value.startsWith(SSM_LOOKUP_PLACEHOLDER_PREFIX);
}

/** A DataZone resource whose name a config `nameOverride` can set. */
export type DataZoneNamedResourceType = 'connection' | 'dataSource' | 'subscriptionTarget';

/** Inputs for `dataZoneResourceName`. */
export interface DataZoneResourceNameProps {
  /** The resource the name is for, which decides the CloudFormation `Name` constraint applied to `nameOverride`. */
  readonly resourceType: DataZoneNamedResourceType;
  /** Names the project and entry in validation errors, e.g. `Redshift connection 'x'`. */
  readonly context: string;
  /** The name MDAA generates from the naming config, used when `nameOverride` is unset. */
  readonly generatedName: string;
  /** A name to use verbatim, bypassing MDAA naming. */
  readonly nameOverride?: string;
}

/** CloudFormation `Name` constraints of the DataZone resources a `nameOverride` can set. */
const NAME_OVERRIDE_CONSTRAINTS: {
  [type in DataZoneNamedResourceType]: { pattern: RegExp; rule: string };
} = {
  // AWS::DataZone::Connection Name: ^[\w][\w\.\-\_]*$, max 64.
  connection: {
    pattern: /^\w[\w.-]{0,63}$/,
    rule: '1-64 characters: a letter, digit or underscore, then letters, digits, underscores, periods or hyphens',
  },
  // AWS::DataZone::DataSource and AWS::DataZone::SubscriptionTarget Name: 1-256 characters.
  dataSource: { pattern: /^[\s\S]{1,256}$/, rule: '1-256 characters' },
  subscriptionTarget: { pattern: /^[\s\S]{1,256}$/, rule: '1-256 characters' },
};

/**
 * The name for a DataZone connection, data source or subscription target: `nameOverride`
 * verbatim when set (no prefix, lowercasing or hashing), otherwise the generated name. A set
 * override is checked against the resource's CloudFormation `Name` constraint, unless it is
 * unresolved at synth. It is deliberately not passed through MDAA's resource-name validation,
 * which rejects the spaces data source and subscription target names accept.
 */
export function dataZoneResourceName(props: DataZoneResourceNameProps): string {
  const nameOverride = props.nameOverride;
  if (nameOverride === undefined) {
    return props.generatedName;
  }
  const constraint = NAME_OVERRIDE_CONSTRAINTS[props.resourceType];
  if (!isUnresolvedAtSynth(nameOverride) && !constraint.pattern.test(nameOverride)) {
    throw new Error(`${props.context}: nameOverride '${nameOverride}' is invalid; expected ${constraint.rule}.`);
  }
  return nameOverride;
}

/** A config entry, for error messages, and the name its resource gets. */
export interface ResourceNameEntry {
  /** The entry's config path, e.g. `connections.customer-redshift`. */
  readonly entry: string;
  /** The resource's name: the entry's `nameOverride`, or the name MDAA generates for it. */
  readonly name: string;
}

/**
 * Throws if two entries' resources get the same name, which would otherwise surface only as a
 * deploy-time conflict: a `nameOverride` loses the uniqueness MDAA naming provides, and
 * different config sections can generate the same name from the same key (e.g. a `connections`
 * entry and an `s3` data source). Names unresolved at synth are compared as written, so the same
 * SSM reference twice is a duplicate and different references are not.
 */
export function checkUniqueResourceNames(context: string, resourceKind: string, entries: ResourceNameEntry[]): void {
  const seen = new Map<string, string>();
  entries.forEach(({ entry, name }) => {
    const first = seen.get(name);
    if (first !== undefined) {
      throw new Error(
        `${context}: ${first} and ${entry} both get ${resourceKind} name '${name}'; names must be unique.`,
      );
    }
    seen.set(name, entry);
  });
}

/**
 * The name MDAA generates for a DataZone data source from its config key. Shared by the
 * SageMaker Project and DataOps Project modules, whose data sources can live in the same project.
 */
export function generatedDataSourceName(naming: IMdaaResourceNaming, key: string): string {
  return naming.withResourceType(MdaaResourceType.DATAZONE_DATASOURCE).resourceName(key);
}
