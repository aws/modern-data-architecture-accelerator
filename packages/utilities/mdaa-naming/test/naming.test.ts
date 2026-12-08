/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaDefaultResourceNaming, MdaaResourceNamingConfig, MdaaResourceType } from '../lib';
import { App, Aws } from 'aws-cdk-lib';

describe('MdaaDefaultResourceNaming', () => {
  const namingProps: MdaaResourceNamingConfig = {
    cdkNode: new App().node,
    org: 'test-org',
    env: 'test-env',
    domain: 'test-domain',
    moduleName: 'test-module',
  };

  const naming = new MdaaDefaultResourceNaming(namingProps);

  test('resourceName', () => {
    expect(naming.resourceName()).toBe('test-org-test-env-test-domain-test-module');
    expect(naming.resourceName('test-resource')).toBe('test-org-test-env-test-domain-test-module-test-resource');
    const newName = naming.resourceName('x'.repeat(100), 20);
    expect(newName.length).toBe(20);
    expect(newName).toBe('test-org-te-5a4488cb');
  });

  test('resourceName lower-cases around an unresolved suffix, leaving the token intact', () => {
    // An env-agnostic synth reaches naming with the AWS::AccountId pseudo-parameter in the suffix
    // (e.g. a bucket name built as `<domain>-<region>-<account>-tooling`). The literal text still has
    // to be lower-cased — a name that skipped it would break S3 outright and silently diverge from the
    // naming convention elsewhere — while the marker must survive for CloudFormation to resolve it.
    // Truncation is skipped either way, since the resolved length is unknown at synth.
    const suffix = `my-Domain-${Aws.ACCOUNT_ID}-tooling`;
    expect(naming.resourceName(suffix, 63)).toBe(
      `test-org-test-env-test-domain-test-module-my-domain-${Aws.ACCOUNT_ID}-tooling`,
    );
  });

  test('resourceName preserves a non-pseudo-parameter token id when lower-casing', () => {
    // A token sourced from an SSM lookup renders as `${Token[TOKEN.<n>]}`. The previous implementation
    // lower-cased the whole name and repaired only this shape afterwards; pseudo-parameter ids such as
    // AWS.AccountId were left corrupted. Both shapes now come through untouched.
    expect(naming.resourceName('My-Bucket-${Token[TOKEN.123]}', 63)).toBe(
      'test-org-test-env-test-domain-test-module-my-bucket-${Token[TOKEN.123]}',
    );
  });

  test('resourceName does not truncate an unresolved name past maxLength', () => {
    const longSuffix = `${'x'.repeat(100)}-${Aws.REGION}`;
    const name = naming.resourceName(longSuffix, 20);
    expect(name).toContain(Aws.REGION);
    expect(name.length).toBeGreaterThan(20);
  });

  test('resourceName leaves a name unresolved through a base component intact, with no suffix', () => {
    // The base name can be unresolved on its own: a config that derives `org` from an SSM lookup
    // leaves a token in the base while the suffix is resolved or absent. The early return has to key
    // off the assembled name, not the suffix, or a name like this would be truncated mid-token.
    const tokenizedBase = new MdaaDefaultResourceNaming({ ...namingProps, org: Aws.ACCOUNT_ID });
    expect(tokenizedBase.resourceName(undefined, 20)).toBe(`${Aws.ACCOUNT_ID}-test-env-test-domain-test-module`);
    expect(tokenizedBase.resourceName('test-resource', 20)).toBe(
      `${Aws.ACCOUNT_ID}-test-env-test-domain-test-module-test-resource`,
    );
  });

  test('ssmPath', () => {
    expect(naming.ssmPath('test-path')).toBe('/test-org/test-domain/test-module/test-path');
    expect(naming.ssmPath('test-path', false)).toBe('/test-org/test-domain/test-path');
    expect(naming.ssmPath('${Token[TOKEN.123]}')).toBe('/test-org/test-domain/test-module/${Token[TOKEN.123]}');
    expect(naming.ssmPath('${Token[TOKEN.123]}', true, true)).toBe(
      '/test-org/test-domain/test-module/${Token[TOKEN.123]}',
    );
  });

  test('exportName', () => {
    expect(naming.exportName('test-path')).toBe('test-org:test-domain:test-module:test-path');

    expect(naming.exportName('${Token[TOKEN.123]}')).toBe('test-org:test-domain:test-module:${Token[TOKEN.123]}');
  });

  test('stackName', () => {
    expect(naming.stackName()).toBe('test-org-test-env-test-domain-test-module');
    expect(naming.stackName('test-module')).toBe('test-org-test-env-test-domain-test-module-test-module');
  });

  test('withModuleName', () => {
    expect(naming.withModuleName('test-new-module').resourceName()).toBe(
      'test-org-test-env-test-domain-test-new-module',
    );
  });

  test('withOrg', () => {
    const newNaming = naming.withOrg('new-org');
    expect(newNaming.resourceName()).toBe('new-org-test-env-test-domain-test-module');
  });

  test('withEnv', () => {
    const newNaming = naming.withEnv('new-env');
    expect(newNaming.resourceName()).toBe('test-org-new-env-test-domain-test-module');
  });

  test('withDomain', () => {
    const newNaming = naming.withDomain('new-domain');
    expect(newNaming.resourceName()).toBe('test-org-test-env-new-domain-test-module');
  });

  test('withSuffix', () => {
    const newNaming = naming.withSuffix('suffix');
    expect(newNaming.resourceName()).toBe('test-org-test-env-test-domain-test-module-suffix');
  });

  test('withResourceType (default impl is a no-op)', () => {
    expect(naming.withResourceType(MdaaResourceType.S3_BUCKET).resourceName('bronze')).toBe(
      naming.resourceName('bronze'),
    );
    expect(naming.withResourceType(MdaaResourceType.LAMBDA_FUNCTION).resourceName()).toBe(naming.resourceName());
    // Newer AgentCore resource types also resolve through the no-op default (no naming logic of their own).
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_GATEWAY).resourceName('gw')).toBe(
      naming.resourceName('gw'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_GATEWAY_TARGET).resourceName('tgt')).toBe(
      naming.resourceName('tgt'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_POLICY_ENGINE).resourceName('engine')).toBe(
      naming.resourceName('engine'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_POLICY).resourceName('policy')).toBe(
      naming.resourceName('policy'),
    );
    // S3 Tables resource type resolves through the no-op default as well.
    expect(naming.withResourceType(MdaaResourceType.S3_TABLES).resourceName('analytics')).toBe(
      naming.resourceName('analytics'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_HARNESS).resourceName('harness')).toBe(
      naming.resourceName('harness'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_MEMORY).resourceName('memory')).toBe(
      naming.resourceName('memory'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_EVALUATOR).resourceName('eval')).toBe(
      naming.resourceName('eval'),
    );
    expect(naming.withResourceType(MdaaResourceType.BEDROCK_AGENTCORE_ONLINE_EVALUATION).resourceName('watch')).toBe(
      naming.resourceName('watch'),
    );
    expect(naming.withResourceType(MdaaResourceType.EC2_NETWORK_INTERFACE).resourceName('eni')).toBe(
      naming.resourceName('eni'),
    );
    expect(naming.withResourceType(MdaaResourceType.SSM_DOCUMENT).resourceName('runbook')).toBe(
      naming.resourceName('runbook'),
    );
    // DataZone Connection resource type also resolves through the no-op default.
    expect(naming.withResourceType(MdaaResourceType.DATAZONE_CONNECTION).resourceName('conn')).toBe(
      naming.resourceName('conn'),
    );
    expect(naming.withResourceType(MdaaResourceType.DATAZONE_SUBSCRIPTION_TARGET).resourceName('st')).toBe(
      naming.resourceName('st'),
    );
    expect(naming.withResourceType(MdaaResourceType.CLOUDWATCH_ALARM).resourceName('alarm')).toBe(
      naming.resourceName('alarm'),
    );
  });

  test('ssmOrgPath', () => {
    expect(naming.ssmOrgPath('test-path')).toBe('/test-org/test-path');
    expect(naming.ssmOrgPath('/test-path')).toBe('/test-org/test-path');
    expect(naming.ssmOrgPath('TEST-PATH', false)).toBe('/test-org/TEST-PATH');
  });

  test('ssmDomainPath', () => {
    expect(naming.ssmDomainPath('test-path')).toBe('/test-org/test-domain/test-path');
    expect(naming.ssmDomainPath('/test-path')).toBe('/test-org/test-domain/test-path');
    expect(naming.ssmDomainPath('TEST-PATH', false)).toBe('/test-org/test-domain/TEST-PATH');
  });

  test('ssmEnvPath', () => {
    expect(naming.ssmEnvPath('test-path')).toBe('/test-org/test-domain/test-env/test-path');
    expect(naming.ssmEnvPath('/test-path')).toBe('/test-org/test-domain/test-env/test-path');
    expect(naming.ssmEnvPath('TEST-PATH', false)).toBe('/test-org/test-domain/test-env/TEST-PATH');
  });

  test('ssmPath with lowerCase false', () => {
    expect(naming.ssmPath('TEST-PATH', true, false)).toBe('/test-org/test-domain/test-module/TEST-PATH');
  });

  test('stackName sanitizes special characters', () => {
    const specialNaming = new MdaaDefaultResourceNaming({
      cdkNode: new App().node,
      org: 'test_org',
      env: 'test_env',
      domain: 'test_domain',
      moduleName: 'test_module',
    });
    expect(specialNaming.stackName()).toBe('test-org-test-env-test-domain-test-module');
  });

  describe('@mdaaIncludeEnvInSsmPath flag', () => {
    const namingWithEnvFlag = (env: string, flagValue: unknown = true) =>
      new MdaaDefaultResourceNaming({
        cdkNode: new App({ context: { '@mdaaIncludeEnvInSsmPath': flagValue } }).node,
        org: 'test-org',
        env,
        domain: 'test-domain',
        moduleName: 'test-module',
      });

    test('ssmPath includes env after domain when flag is true', () => {
      const envNaming = namingWithEnvFlag('dev');
      expect(envNaming.ssmPath('test-path')).toBe('/test-org/test-domain/dev/test-module/test-path');
      expect(envNaming.ssmPath('test-path', false)).toBe('/test-org/test-domain/dev/test-path');
      expect(envNaming.ssmPath('TEST-PATH', true, false)).toBe('/test-org/test-domain/dev/test-module/TEST-PATH');
    });

    test('exportName includes env after domain when flag is true', () => {
      const envNaming = namingWithEnvFlag('dev');
      expect(envNaming.exportName('test-path')).toBe('test-org:test-domain:dev:test-module:test-path');
    });

    test('flag accepts the string "true" as well as boolean true', () => {
      const stringNaming = namingWithEnvFlag('dev', 'true');
      expect(stringNaming.ssmPath('test-path')).toBe('/test-org/test-domain/dev/test-module/test-path');
      expect(stringNaming.exportName('test-path')).toBe('test-org:test-domain:dev:test-module:test-path');
    });

    test('flag is off for boolean false, string "false", and absent', () => {
      // Boolean false
      const falseNaming = namingWithEnvFlag('dev', false);
      expect(falseNaming.ssmPath('test-path')).toBe('/test-org/test-domain/test-module/test-path');
      expect(falseNaming.exportName('test-path')).toBe('test-org:test-domain:test-module:test-path');
      // String "false"
      const falseStringNaming = namingWithEnvFlag('dev', 'false');
      expect(falseStringNaming.ssmPath('test-path')).toBe('/test-org/test-domain/test-module/test-path');
      // Absent (no context key at all)
      expect(naming.ssmPath('test-path')).toBe('/test-org/test-domain/test-module/test-path');
      expect(naming.exportName('test-path')).toBe('test-org:test-domain:test-module:test-path');
    });

    test('flag throws on any value other than true/false', () => {
      for (const bad of ['yes', '1', 'True', 'TRUE', ' true ', 'enabled']) {
        const badNaming = namingWithEnvFlag('dev', bad);
        expect(() => badNaming.ssmPath('test-path')).toThrow(/Expected 'true' or 'false'/);
      }
    });

    test('two environments of the same module do not collide when flag is true', () => {
      const devNaming = namingWithEnvFlag('dev');
      const prodNaming = namingWithEnvFlag('prod');
      expect(devNaming.ssmPath('kms/cmk/arn')).toBe('/test-org/test-domain/dev/test-module/kms/cmk/arn');
      expect(prodNaming.ssmPath('kms/cmk/arn')).toBe('/test-org/test-domain/prod/test-module/kms/cmk/arn');
      expect(devNaming.ssmPath('kms/cmk/arn')).not.toBe(prodNaming.ssmPath('kms/cmk/arn'));
      expect(devNaming.exportName('kms:cmk:arn')).not.toBe(prodNaming.exportName('kms:cmk:arn'));
    });
  });
});
