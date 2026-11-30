/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { IMdaaResourceNaming, MdaaResourceNamingConfig, MdaaResourceType } from '@aws-mdaa/naming';

/**
 * A test naming implementation whose `withResourceType` changes the generated name, as a custom
 * naming module may. `MdaaDefaultResourceNaming.withResourceType` is a no-op, so tests built on it
 * can't tell whether two names derived for the same resource agree on its type. Wrap a naming in
 * this to make a disagreement show up as different names.
 *
 * `resourceName` puts the resource type in front of the suffix: `<org>-<env>-<domain>-<module>-<type>-<suffix>`.
 * Every other method delegates to the wrapped naming.
 *
 * `withResourceType` replaces any type set before rather than adding to it. So if a function is
 * created from a naming that already has a type and its grant from one that doesn't (or the other
 * way round), this naming gives both the same name, where a naming module that combines types
 * would not. No MDAA construct mixes the two today.
 */
export class MdaaResourceTypeAwareTestNaming implements IMdaaResourceNaming {
  private readonly base: IMdaaResourceNaming;
  private readonly resourceType?: MdaaResourceType;

  /**
   * @param base The naming to delegate to.
   * @param resourceType The resource type to put in names. Set by `withResourceType`.
   */
  constructor(base: IMdaaResourceNaming, resourceType?: MdaaResourceType) {
    this.base = base;
    this.resourceType = resourceType;
  }

  public get props(): MdaaResourceNamingConfig {
    return this.base.props;
  }

  public withOrg(org: string): IMdaaResourceNaming {
    return new MdaaResourceTypeAwareTestNaming(this.base.withOrg(org), this.resourceType);
  }

  public withEnv(env: string): IMdaaResourceNaming {
    return new MdaaResourceTypeAwareTestNaming(this.base.withEnv(env), this.resourceType);
  }

  public withDomain(domain: string): IMdaaResourceNaming {
    return new MdaaResourceTypeAwareTestNaming(this.base.withDomain(domain), this.resourceType);
  }

  public withModuleName(moduleName: string): IMdaaResourceNaming {
    return new MdaaResourceTypeAwareTestNaming(this.base.withModuleName(moduleName), this.resourceType);
  }

  public withSuffix(suffix: string): IMdaaResourceNaming {
    return new MdaaResourceTypeAwareTestNaming(this.base.withSuffix(suffix), this.resourceType);
  }

  /** Returns a naming that puts `resourceType` in names, replacing any type set before. */
  public withResourceType(resourceType: MdaaResourceType): IMdaaResourceNaming {
    return new MdaaResourceTypeAwareTestNaming(this.base, resourceType);
  }

  public resourceName(resourceNameSuffix?: string, maxLength?: number): string {
    if (!this.resourceType) {
      return this.base.resourceName(resourceNameSuffix, maxLength);
    }
    const typedSuffix = resourceNameSuffix ? `${this.resourceType}-${resourceNameSuffix}` : this.resourceType;
    return this.base.resourceName(typedSuffix, maxLength);
  }

  public stackName(stackName?: string): string {
    return this.base.stackName(stackName);
  }

  public exportName(path: string): string {
    return this.base.exportName(path);
  }

  public ssmPath(path: string, includeModuleName?: boolean, lowerCase?: boolean): string {
    return this.base.ssmPath(path, includeModuleName, lowerCase);
  }

  public ssmOrgPath(path: string, lowerCase?: boolean): string {
    return this.base.ssmOrgPath(path, lowerCase);
  }

  public ssmDomainPath(path: string, lowerCase?: boolean): string {
    return this.base.ssmDomainPath(path, lowerCase);
  }

  public ssmEnvPath(path: string, lowerCase?: boolean): string {
    return this.base.ssmEnvPath(path, lowerCase);
  }
}
