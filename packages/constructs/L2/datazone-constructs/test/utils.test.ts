/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaResourceType } from '@aws-mdaa/naming';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Token } from 'aws-cdk-lib';
import {
  checkUniqueResourceNames,
  dataZoneResourceName,
  generatedDataSourceName,
  isUnresolvedAtSynth,
  validatePrincipal,
  resolveCrossAccountProvisioningRole,
} from '../lib/utils';
import { PolicyPrincipal } from '../lib';

describe('Utils Tests', () => {
  describe('validatePrincipal', () => {
    test('should pass with exactly one property - userName', () => {
      const principal: PolicyPrincipal = { userName: 'test-user' };
      expect(() => validatePrincipal(principal)).not.toThrow();
    });

    test('should pass with exactly one property - groupName', () => {
      const principal: PolicyPrincipal = { groupName: 'test-group' };
      expect(() => validatePrincipal(principal)).not.toThrow();
    });

    test('should pass with exactly one property - accountName', () => {
      const principal: PolicyPrincipal = { accountName: 'test-account' };
      expect(() => validatePrincipal(principal)).not.toThrow();
    });

    test('should pass with exactly one property - allUsersGrantFilter', () => {
      const principal: PolicyPrincipal = { allUsersGrantFilter: true };
      expect(() => validatePrincipal(principal)).not.toThrow();
    });

    test('should pass with exactly one property - userIdentifier', () => {
      const principal: PolicyPrincipal = {
        userIdentifier: { name: 'user', identifier: 'arn:aws:iam::123456789012:role/test' },
      };
      expect(() => validatePrincipal(principal)).not.toThrow();
    });

    test('should pass with exactly one property - groupIdentifier', () => {
      const principal: PolicyPrincipal = {
        groupIdentifier: { name: 'group', identifier: 'group-id-123' },
      };
      expect(() => validatePrincipal(principal)).not.toThrow();
    });

    test('should throw error when no properties are specified', () => {
      const principal: PolicyPrincipal = {};
      expect(() => validatePrincipal(principal)).toThrow(
        'Invalid principal configuration: must specify exactly one of allUsersGrantFilter, userName, userIdentifier, groupName, groupIdentifier or accountName',
      );
    });

    test('should throw error when multiple properties are specified', () => {
      const principal: PolicyPrincipal = { userName: 'test-user', groupName: 'test-group' };
      expect(() => validatePrincipal(principal)).toThrow(
        'Invalid principal configuration: must specify exactly one of allUsersGrantFilter, userName, userIdentifier, groupName, groupIdentifier or accountName',
      );
    });

    test('should throw error when three properties are specified', () => {
      const principal: PolicyPrincipal = {
        userName: 'test-user',
        groupName: 'test-group',
        accountName: 'test-account',
      };
      expect(() => validatePrincipal(principal)).toThrow(
        'Invalid principal configuration: must specify exactly one of allUsersGrantFilter, userName, userIdentifier, groupName, groupIdentifier or accountName',
      );
    });
  });

  describe('resolveCrossAccountProvisioningRole', () => {
    test('should return arn when arn is provided', () => {
      const roleRef = { arn: 'arn:aws:iam::123456789012:role/test-role' };
      const result = resolveCrossAccountProvisioningRole(roleRef, '123456789012', 'aws');
      expect(result).toBe('arn:aws:iam::123456789012:role/test-role');
    });

    test('should construct arn from name when name is provided', () => {
      const roleRef = { name: 'test-role' };
      const result = resolveCrossAccountProvisioningRole(roleRef, '123456789012', 'aws');
      expect(result).toBe('arn:aws:iam::123456789012:role/test-role');
    });

    test('should construct arn with correct partition', () => {
      const roleRef = { name: 'test-role' };
      const result = resolveCrossAccountProvisioningRole(roleRef, '123456789012', 'aws-cn');
      expect(result).toBe('arn:aws-cn:iam::123456789012:role/test-role');
    });

    test('should throw error when neither arn nor name is provided', () => {
      const roleRef = {};
      expect(() => resolveCrossAccountProvisioningRole(roleRef, '123456789012', 'aws')).toThrow(
        'Associated account provisioningRole must have either arn or name defined',
      );
    });

    test('should prefer arn over name when both are provided', () => {
      const roleRef = { arn: 'arn:aws:iam::111111111111:role/arn-role', name: 'name-role' };
      const result = resolveCrossAccountProvisioningRole(roleRef, '123456789012', 'aws');
      expect(result).toBe('arn:aws:iam::111111111111:role/arn-role');
    });
  });

  describe('isUnresolvedAtSynth', () => {
    test.each([
      ['a CDK token', Token.asString({ Ref: 'TestParam' })],
      ['a CloudFormation dynamic reference', '{{resolve:ssm:/test/param}}'],
      ['an SSM lookup placeholder', 'dummy-value-for-/test/param'],
    ])('treats %s as unresolved', (_label, value) => {
      expect(isUnresolvedAtSynth(value)).toBe(true);
    });

    test('treats a literal as resolved', () => {
      expect(isUnresolvedAtSynth('test-workgroup')).toBe(false);
    });
  });

  describe('dataZoneResourceName', () => {
    const base = { context: "Test entry 'x'", generatedName: 'test-org-test-env-generated' };

    test('returns the generated name without an override', () => {
      expect(dataZoneResourceName({ ...base, resourceType: 'connection' })).toBe('test-org-test-env-generated');
    });

    test.each([
      ['connection', 'Customer_Warehouse.v2-01'],
      ['dataSource', 'Customer Gold (Redshift)'],
      ['subscriptionTarget', 'Legacy domain subscriptions'],
    ] as const)('uses a valid %s override verbatim', (resourceType, nameOverride) => {
      expect(dataZoneResourceName({ ...base, resourceType, nameOverride })).toBe(nameOverride);
    });

    test.each([
      ['connection', 'Customer Warehouse'],
      ['connection', '-starts-with-hyphen'],
      ['connection', 'c'.repeat(65)],
      ['dataSource', ''],
      ['dataSource', 'd'.repeat(257)],
      ['subscriptionTarget', ''],
    ] as const)('rejects an invalid %s override %p', (resourceType, nameOverride) => {
      expect(() => dataZoneResourceName({ ...base, resourceType, nameOverride })).toThrow(
        /^Test entry 'x': nameOverride '.*' is invalid; expected /,
      );
    });

    test('skips the check for a value unresolved at synth', () => {
      const nameOverride = '{{resolve:ssm:/test/connection-name}}';
      expect(dataZoneResourceName({ ...base, resourceType: 'connection', nameOverride })).toBe(nameOverride);
    });
  });

  describe('checkUniqueResourceNames', () => {
    test('allows distinct names', () => {
      expect(() =>
        checkUniqueResourceNames('Project p', 'connection', [
          { entry: 'connections.a', name: 'A' },
          { entry: 'connections.b', name: 'B' },
        ]),
      ).not.toThrow();
    });

    test('rejects two entries with the same name', () => {
      expect(() =>
        checkUniqueResourceNames('Project p', 'connection', [
          { entry: 'connections.a', name: 'Same' },
          { entry: 'dataSources.b', name: 'Same' },
        ]),
      ).toThrow("Project p: connections.a and dataSources.b both get connection name 'Same'; names must be unique.");
    });

    test('treats the same unresolved reference twice as a duplicate', () => {
      expect(() =>
        checkUniqueResourceNames('Project p', 'connection', [
          { entry: 'connections.a', name: '{{resolve:ssm:/test/name}}' },
          { entry: 'connections.b', name: '{{resolve:ssm:/test/name}}' },
        ]),
      ).toThrow(/connections.a and connections.b both get connection name/);
    });

    test('allows different unresolved references', () => {
      expect(() =>
        checkUniqueResourceNames('Project p', 'connection', [
          { entry: 'connections.a', name: '{{resolve:ssm:/test/name-a}}' },
          { entry: 'connections.b', name: '{{resolve:ssm:/test/name-b}}' },
        ]),
      ).not.toThrow();
    });
  });

  describe('generatedDataSourceName', () => {
    test('names a data source with the DATAZONE_DATASOURCE resource type', () => {
      const naming = new MdaaTestApp().naming;
      expect(generatedDataSourceName(naming, 'customer-gold')).toBe(
        naming.withResourceType(MdaaResourceType.DATAZONE_DATASOURCE).resourceName('customer-gold'),
      );
    });
  });
});
