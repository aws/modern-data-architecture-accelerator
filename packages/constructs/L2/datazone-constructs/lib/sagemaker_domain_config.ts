/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Token } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { DomainConfig, DomainConfigProps } from './domain_config';

export interface SageMakerDomainConfigProps extends DomainConfigProps {
  /**
   * Set automatically by the SageMaker domain module when it creates per-associated-account
   * form-type bridge roles; do not set this in config. A cross-account project creating
   * metadataForms combines this base with its own account id to build the name (and ARN) of
   * its account's bridge role, the role form-type creation is routed through.
   *
   * Use cases: Cross-account SMUS/DataZone projects declaring metadataForms
   *
   * AWS: IAM role naming for the per-associated-account form-type bridge role
   *
   * Validation: Optional; <=51 characters; set automatically by the SageMaker domain module
   */
  readonly formTypeBridgeRoleNameBase?: string;
}

// Keyed by instance, same reasoning as DomainConfig's own WeakMaps (see domain_config.ts):
// keeps this bookkeeping out of config-schema.json/SCHEMA.md.
const formTypeBridgeRoleNameBaseByInstance = new WeakMap<SageMakerDomainConfig, string>();

/**
 * DomainConfig specialized for SageMaker (DataZone V2 / SMUS) domains -- the only domain
 * version that supports per-associated-account form-type bridge roles for cross-account
 * metadataForms creation (see CommonDomainHelper.createFormTypeBridgeRoles). Kept separate
 * from the shared DomainConfig so DataZone V1-only modules, and every module that only ever
 * embeds a plain DomainConfig (e.g. via the SageMaker blueprint config shared by every
 * module's base config), never show formTypeBridgeRoleNameBase in their schema.
 */
export class SageMakerDomainConfig extends DomainConfig {
  public static readonly SSM_PARAM_FORM_TYPE_BRIDGE_ROLE_NAME_BASE = 'form_type_bridge_role_name_base';

  public constructor(scope: Construct, id: string, props: SageMakerDomainConfigProps) {
    super(scope, id, props);

    // Stashed in the WeakMap below, not a class field: typescript-json-schema doesn't respect
    // `private`, so a class field here would leak into every schema that embeds this type the
    // same way the base DomainConfig's own bookkeeping would (see domain_config.ts).
    if (props.formTypeBridgeRoleNameBase) {
      formTypeBridgeRoleNameBaseByInstance.set(this, props.formTypeBridgeRoleNameBase);
    }

    // Only published when the writer actually computed one (domains with associatedAccounts);
    // reading the constructor prop directly here, rather than through the lazy getter below,
    // avoids the writer creating a circular SSM read of the param it's about to write when a
    // domain without associatedAccounts never set it.
    if (props.createConfigParams && props.formTypeBridgeRoleNameBase) {
      this.configParamArns = [
        ...this.configParamArns,
        this.createDomainConfigParam(
          SageMakerDomainConfig.SSM_PARAM_FORM_TYPE_BRIDGE_ROLE_NAME_BASE,
          props.formTypeBridgeRoleNameBase,
        ).parameterArn,
      ];
    }
  }

  /**
   * Builds the full name of an associated account's form-type bridge role from the domain's
   * base name (see resolveFormTypeBridgeRoleNameBase) and that account's id. Shared by the
   * domain side (creating the role) and the project side (building its ARN) so both compute
   * byte-identical names without any direct coordination.
   *
   * IAM role names cap at 64 characters; base is already held to <=51 (see
   * CommonDomainHelper.createFormTypeBridgeRoles) to leave room for a real 12-digit AWS
   * account id, but test/sample configs sometimes use longer human-readable placeholders
   * (e.g. "test-account-2") in place of one. Falling back to the last 12 characters keeps the
   * combined name within the limit either way; a real deployment's account id is already
   * exactly 12 digits, so this never engages there.
   *
   * accountId must be resolved before it reaches here -- an unresolved CDK token (e.g.
   * "${Token[AWS.AccountId.8]}") is rejected outright rather than sliced: slicing a token's
   * stringified placeholder would silently splice garbage into the role name instead of the
   * real account id, synthesizing an assumeRoleArn/membership for a role that doesn't exist.
   * Callers must resolve or reject the account id before calling this (see
   * SagemakerProjectL3Construct's isCrossAccount/accountIsUnresolved handling).
   */
  public static formTypeBridgeRoleName(formTypeBridgeRoleNameBase: string, accountId: string): string {
    if (Token.isUnresolved(accountId)) {
      throw new Error('formTypeBridgeRoleName requires a resolved account id, not an unresolved CDK token.');
    }
    const suffix = accountId.length > 12 ? accountId.slice(-12) : accountId;
    return `${formTypeBridgeRoleNameBase}-${suffix}`;
  }

  /**
   * Base name for this domain's per-associated-account form-type bridge roles. Resolved
   * lazily (only on first call) and only via SSM when the writer didn't pass it directly, so
   * a domain that hasn't been redeployed with this field -- and a project that never calls
   * this -- never need the backing SSM param to exist.
   */
  public resolveFormTypeBridgeRoleNameBase(): string {
    const cached = formTypeBridgeRoleNameBaseByInstance.get(this);
    if (cached !== undefined) {
      return cached;
    }
    const resolved = this.ssmParamArnOrName(
      'ssm-form-type-bridge-role-name-base',
      `${this.ssmParamBase}/${SageMakerDomainConfig.SSM_PARAM_FORM_TYPE_BRIDGE_ROLE_NAME_BASE}`,
    ).stringValue;
    formTypeBridgeRoleNameBaseByInstance.set(this, resolved);
    return resolved;
  }
}
