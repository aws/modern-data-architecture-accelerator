/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Aws, Stack } from 'aws-cdk-lib';
import { SageMakerDomainConfig } from '../lib/sagemaker_domain_config';

describe('SageMakerDomainConfig Tests', () => {
  let testApp: MdaaTestApp;
  let testStack: Stack;

  beforeEach(() => {
    testApp = new MdaaTestApp({ '@aws-mdaa/skipCreateParams': 'false' });
    testStack = testApp.testStack;
  });

  describe('formTypeBridgeRoleName', () => {
    test('builds the name by appending a resolved 12-digit account id verbatim', () => {
      expect(SageMakerDomainConfig.formTypeBridgeRoleName('base', '123456789012')).toBe('base-123456789012');
    });

    test('slices a literal, non-token placeholder longer than 12 characters to its last 12 characters', () => {
      expect(SageMakerDomainConfig.formTypeBridgeRoleName('base', 'test-account-2')).toBe('base-st-account-2');
    });

    test('throws rather than slicing an unresolved CDK token', () => {
      expect(() => SageMakerDomainConfig.formTypeBridgeRoleName('base', Aws.ACCOUNT_ID)).toThrow(
        'requires a resolved account id',
      );
    });
  });

  describe('formTypeBridgeRoleNameBase SSM param and resolution', () => {
    test('publishes a form_type_bridge_role_name_base SSM parameter when the base is set', () => {
      const domainConfig = new SageMakerDomainConfig(testStack, 'bridge-base-param-config', {
        ssmParamBase: '/test-ssm',
        naming: testApp.naming,
        createConfigParams: true,
        formTypeBridgeRoleNameBase: 'b',
      });
      expect(domainConfig.configParamArns).toHaveLength(10);

      const template = Template.fromStack(testStack);
      template.hasResourceProperties('AWS::SSM::Parameter', {
        Name: Match.stringLikeRegexp('/form_type_bridge_role_name_base$'),
        Value: 'b',
      });
    });

    test('publishes no form_type_bridge_role_name_base SSM parameter when the base is unset', () => {
      const domainConfig = new SageMakerDomainConfig(testStack, 'no-bridge-base-param-config', {
        ssmParamBase: '/test-ssm',
        naming: testApp.naming,
        createConfigParams: true,
      });
      expect(domainConfig.configParamArns).toHaveLength(9);

      const template = Template.fromStack(testStack);
      const matches = Object.values(template.findResources('AWS::SSM::Parameter')).filter(r =>
        (r.Properties?.Name as string | undefined)?.endsWith('/form_type_bridge_role_name_base'),
      );
      expect(matches).toHaveLength(0);
    });

    test('resolveFormTypeBridgeRoleNameBase returns the prop value directly, with no SSM read', () => {
      const domainConfig = new SageMakerDomainConfig(testStack, 'bridge-base-resolve-prop-config', {
        ssmParamBase: 'arn:aws:ssm:test-region:999999999999:parameter/test-ssm',
        naming: testApp.naming,
        formTypeBridgeRoleNameBase: 'b',
      });

      expect(domainConfig.resolveFormTypeBridgeRoleNameBase()).toBe('b');

      const template = Template.fromStack(testStack);
      const json = template.toJSON();
      const matches = Object.entries(json.Parameters ?? {}).filter(([, param]) =>
        (param as { Default?: string }).Default?.endsWith('/form_type_bridge_role_name_base'),
      );
      expect(matches).toHaveLength(0);
    });

    test('resolveFormTypeBridgeRoleNameBase reads SSM once when the prop is unset, and caches the result', () => {
      const domainConfig = new SageMakerDomainConfig(testStack, 'bridge-base-resolve-ssm-config', {
        ssmParamBase: 'arn:aws:ssm:test-region:999999999999:parameter/test-ssm',
        naming: testApp.naming,
      });

      domainConfig.resolveFormTypeBridgeRoleNameBase();
      domainConfig.resolveFormTypeBridgeRoleNameBase();

      const template = Template.fromStack(testStack);
      const json = template.toJSON();
      const matches = Object.entries(json.Parameters ?? {}).filter(([, param]) =>
        (param as { Default?: string }).Default?.endsWith('/form_type_bridge_role_name_base'),
      );
      // Exactly one SSM-backed parameter was created for the base, regardless of the second call.
      expect(matches).toHaveLength(1);
    });
  });

  test('inherits base DomainConfig behavior unchanged (e.g. domain unit lookups via SSM)', () => {
    const domainConfig = new SageMakerDomainConfig(testStack, 'inherits-base-config', {
      ssmParamBase: '/test-ssm',
      naming: testApp.naming,
    });
    expect(domainConfig.getDomainUnitId('/unit1')).toBeDefined();
  });
});
