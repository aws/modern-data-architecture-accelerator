/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaResourceType } from '@aws-mdaa/naming';
import { MdaaResourceTypeAwareTestNaming, MdaaTestApp } from '../lib';

describe('MdaaResourceTypeAwareTestNaming', () => {
  const testApp = new MdaaTestApp();
  const naming = new MdaaResourceTypeAwareTestNaming(testApp.naming);
  const prefix = 'test-org-test-env-test-domain-test-module';

  test('names like the wrapped naming until a resource type is set', () => {
    expect(naming.resourceName('suffix')).toBe(`${prefix}-suffix`);
    expect(naming.resourceName()).toBe(prefix);
  });

  test('puts the resource type in front of the suffix', () => {
    const lambdaNaming = naming.withResourceType(MdaaResourceType.LAMBDA_FUNCTION);
    expect(lambdaNaming.resourceName('suffix')).toBe(`${prefix}-lambda-suffix`);
    expect(lambdaNaming.resourceName()).toBe(`${prefix}-lambda`);
  });

  test('names the same suffix differently for different resource types', () => {
    const lambdaName = naming.withResourceType(MdaaResourceType.LAMBDA_FUNCTION).resourceName('handler', 64);
    const customName = naming.withResourceType(MdaaResourceType.CUSTOM_RESOURCE).resourceName('handler', 64);
    expect(lambdaName).not.toBe(customName);
  });

  test('replaces an earlier resource type rather than stacking it', () => {
    const retyped = naming
      .withResourceType(MdaaResourceType.CUSTOM_RESOURCE)
      .withResourceType(MdaaResourceType.LAMBDA_FUNCTION);
    expect(retyped.resourceName('suffix')).toBe(`${prefix}-lambda-suffix`);
  });

  test('keeps the resource type through the other with* methods', () => {
    const typed = naming.withResourceType(MdaaResourceType.LAMBDA_FUNCTION);
    expect(typed.withOrg('org').resourceName('x')).toBe('org-test-env-test-domain-test-module-lambda-x');
    expect(typed.withEnv('env').resourceName('x')).toBe('test-org-env-test-domain-test-module-lambda-x');
    expect(typed.withDomain('domain').resourceName('x')).toBe('test-org-test-env-domain-test-module-lambda-x');
    expect(typed.withModuleName('module').resourceName('x')).toBe('test-org-test-env-test-domain-module-lambda-x');
    expect(typed.withSuffix('more').resourceName('x')).toBe(`${prefix}-more-lambda-x`);
  });

  test('delegates props, stack, export and SSM names to the wrapped naming', () => {
    const typed = naming.withResourceType(MdaaResourceType.LAMBDA_FUNCTION);
    expect(typed.props).toBe(testApp.naming.props);
    expect(typed.stackName('stack')).toBe(testApp.naming.stackName('stack'));
    expect(typed.exportName('path')).toBe(testApp.naming.exportName('path'));
    expect(typed.ssmPath('path', false, false)).toBe(testApp.naming.ssmPath('path', false, false));
    expect(typed.ssmOrgPath('path')).toBe(testApp.naming.ssmOrgPath('path'));
    expect(typed.ssmDomainPath('path')).toBe(testApp.naming.ssmDomainPath('path'));
    expect(typed.ssmEnvPath('path')).toBe(testApp.naming.ssmEnvPath('path'));
  });
});
