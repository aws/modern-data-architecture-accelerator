/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { join } from 'node:path';

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { ADMIN_ACTIONS } from '@aws-mdaa/kms-constructs';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  BedrockAgentcorePolicyL3Construct,
  BedrockAgentcorePolicyL3ConstructProps,
  PolicyEnforcementMode,
  PolicyValidationMode,
} from '../lib';

const KMS_KEY_ARN = 'arn:test-partition:kms:test-region:111111111111:key/1234abcd-12ab-34cd-56ef-1234567890ab';
const CEDAR_FILE = join(__dirname, 'fixtures', 'sample.cedar');
const EMPTY_CEDAR_FILE = join(__dirname, 'fixtures', 'empty.cedar');
const GATEWAY_ARN_TOKEN_CEDAR_FILE = join(__dirname, 'fixtures', 'gateway-arn-token.cedar');
const TARGET_TOKEN_CEDAR_FILE = join(__dirname, 'fixtures', 'target-token.cedar');
const MALFORMED_TOKEN_ONLY_CEDAR_FILE = join(__dirname, 'fixtures', 'malformed-token-only.cedar');
const TARGET_EMPTY_KEY_TOKEN_CEDAR_FILE = join(__dirname, 'fixtures', 'target-empty-key-token.cedar');
const GATEWAY_ARN_TOKEN_WITH_LEFTOVER_CEDAR_FILE = join(__dirname, 'fixtures', 'gateway-arn-token-with-leftover.cedar');
const GATEWAY_ARN = 'arn:test-partition:bedrock-agentcore:test-region:111111111111:gateway/support-gateway-a1b2c3';

function baseProps(
  testApp: MdaaTestApp,
  roleHelper: MdaaRoleHelper,
  overrides: Partial<BedrockAgentcorePolicyL3ConstructProps> = {},
): BedrockAgentcorePolicyL3ConstructProps {
  return {
    naming: testApp.naming,
    roleHelper,
    dataAdminRoles: [{ name: 'Admin' }],
    policyEngine: { name: 'test-engine' },
    ...overrides,
  };
}

describe('BedrockAgentcorePolicyL3Construct', () => {
  let testApp: MdaaTestApp;
  let roleHelper: MdaaRoleHelper;

  beforeEach(() => {
    testApp = new MdaaTestApp();
    roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);
  });

  test('creates exactly one policy engine, encrypted with a module-created CMK, when kmsKeyArn is omitted', () => {
    new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', baseProps(testApp, roleHelper));
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::BedrockAgentCore::PolicyEngine', 1);
    template.resourceCountIs('AWS::KMS::Key', 1);
    // Asserts the engine is encrypted with *this construct's own* created key (not just any key):
    // the EncryptionKeyArn must resolve via Fn::GetAtt to the module-created PolicyEngineKmsKey.
    template.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', {
      EncryptionKeyArn: {
        'Fn::GetAtt': [Match.stringLikeRegexp('.*PolicyEngineKmsKey.*'), 'Arn'],
      },
    });
    // dataAdminRoles must actually be granted key-admin access on the created key, not just
    // accepted and ignored.
    template.hasResourceProperties('AWS::KMS::Key', {
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Principal: { AWS: '*' },
            Action: Match.arrayWith(ADMIN_ACTIONS as unknown as string[]),
            Condition: { StringLike: { 'aws:userId': Match.anyValue() } },
          }),
        ]),
      },
    });
  });

  test('creates the policy engine with an imported CMK when kmsKeyArn is provided, creating no KMS key', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, { kmsKeyArn: KMS_KEY_ARN }),
    );
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::KMS::Key', 0);
    template.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', {
      EncryptionKeyArn: KMS_KEY_ARN,
    });
  });

  test('creates one policy per entry, referencing the engine id and reading the Cedar statement from disk', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, {
        policies: {
          'allow-reads': {
            cedarFile: CEDAR_FILE,
            enforcementMode: PolicyEnforcementMode.LOG_ONLY,
          },
          'deny-writes': {
            cedarFile: CEDAR_FILE,
            enforcementMode: PolicyEnforcementMode.ACTIVE,
            validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS,
          },
        },
      }),
    );
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::BedrockAgentCore::Policy', 2);
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
      EnforcementMode: 'LOG_ONLY',
      Definition: { Cedar: { Statement: 'permit (principal, action, resource);\n' } },
      PolicyEngineId: Match.anyValue(),
    });
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
      EnforcementMode: 'ACTIVE',
      ValidationMode: 'FAIL_ON_ANY_FINDINGS',
    });
  });

  test('each policy DependsOn the policy engine (explicit, on top of the implicit PolicyEngineId reference)', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, {
        policies: {
          'allow-reads': { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      }),
    );
    const resources = Template.fromStack(testApp.testStack).toJSON().Resources as Record<
      string,
      { Type: string; DependsOn?: string | string[] }
    >;
    const typeOf = (id: string) => resources[id]?.Type;
    const engineId = Object.keys(resources).find(id => typeOf(id) === 'AWS::BedrockAgentCore::PolicyEngine')!;
    const policy = Object.values(resources).find(r => r.Type === 'AWS::BedrockAgentCore::Policy')!;
    const deps = policy.DependsOn ? (Array.isArray(policy.DependsOn) ? policy.DependsOn : [policy.DependsOn]) : [];
    expect(deps).toContain(engineId);
  });

  test('policies DependOn the previous policy in config order, so they are created one at a time', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, {
        policies: {
          first: { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
          second: { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
          third: { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      }),
    );
    const resources = Template.fromStack(testApp.testStack).toJSON().Resources as Record<
      string,
      { Type: string; DependsOn?: string | string[]; Properties?: { Name?: string } }
    >;
    const policyIds = Object.keys(resources).filter(id => resources[id].Type === 'AWS::BedrockAgentCore::Policy');
    const depsOf = (id: string) => {
      const d = resources[id].DependsOn;
      return d ? (Array.isArray(d) ? d : [d]) : [];
    };
    const byKey = (key: string) => policyIds.find(id => id.includes(`policy${key}`))!;
    const [first, second, third] = ['first', 'second', 'third'].map(byKey);
    expect(depsOf(first)).not.toContain(second);
    expect(depsOf(second)).toContain(first);
    expect(depsOf(third)).toContain(second);
    expect(depsOf(third)).not.toContain(first);
  });

  test('throws when a policy sets ACTIVE with no validationMode (no silent default)', () => {
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, {
            policies: {
              'deny-writes': { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.ACTIVE },
            },
          }),
        ),
    ).toThrow(/has enforcementMode ACTIVE but validationMode is "unset"/);
  });

  test('an engine with zero policies is valid (no Policy resources created)', () => {
    new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', baseProps(testApp, roleHelper));
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::BedrockAgentCore::PolicyEngine', 1);
    template.resourceCountIs('AWS::BedrockAgentCore::Policy', 0);
  });

  test('throws naming the policy and path when cedarFile cannot be read', () => {
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, {
            policies: {
              'missing-file': {
                cedarFile: join(__dirname, 'fixtures', 'does-not-exist.cedar'),
                enforcementMode: PolicyEnforcementMode.LOG_ONLY,
              },
            },
          }),
        ),
    ).toThrow(/Policy "missing-file" cedarFile ".*does-not-exist\.cedar" could not be read/);
  });

  test('throws when two policy keys collapse to the same sanitized policy name', () => {
    // Short keys differing only in a character the sanitizer maps identically ('.' and '_' both
    // become '_'), and short enough overall that MDAA naming's maxLength hash-suffixing (which
    // would otherwise make the two resulting names differ) does not kick in - so this isolates the
    // sanitize-collision check itself from that unrelated truncation behavior.
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, {
            policies: {
              'a.b': { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
              a_b: { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
        ),
    ).toThrow(/Policy names collide/);
  });

  test('publishes an SSM parameter for the policy engine KMS key ARN', () => {
    new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', baseProps(testApp, roleHelper));
    const params = Template.fromStack(testApp.testStack).findResources('AWS::SSM::Parameter');
    const kmsKeyArnParam = Object.values(params).find(p => (p.Properties.Name as string).endsWith('/kms-key-arn'));

    expect(kmsKeyArnParam).toBeDefined();
  });

  test('accepts an empty dataAdminRoles array when kmsKeyArn supplies an existing key (unused, but required)', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, { dataAdminRoles: [], kmsKeyArn: KMS_KEY_ARN }),
    );
    const template = Template.fromStack(testApp.testStack);

    // No key is created at all in this branch, so the empty dataAdminRoles array has nothing to
    // apply to - confirms the config is accepted, not that it grants anything.
    template.resourceCountIs('AWS::KMS::Key', 0);
    template.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', { EncryptionKeyArn: KMS_KEY_ARN });
  });

  test('throws when dataAdminRoles is empty and kmsKeyArn is omitted (a retained key would be administrable only via account root)', () => {
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, { dataAdminRoles: [] }),
        ),
    ).toThrow(/dataAdminRoles must contain at least one same-account role/);
  });

  test('throws when dataAdminRoles contains only cross-account roles and kmsKeyArn is omitted', () => {
    // KMS never honours key management across accounts, so a list of cross-account-only roles
    // leaves the retained key administrable by nothing but the account root - the same failure
    // mode the empty-array case guards against, exercised via the .some() branch instead.
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
          ...baseProps(testApp, roleHelper, {
            dataAdminRoles: [{ arn: 'arn:test-partition:iam::999999999999:role/CrossAccountAdmin' }],
          }),
        }),
    ).toThrow(/dataAdminRoles must contain at least one same-account role/);
  });

  test('createParams: false suppresses the module-created KMS key SSM parameter (and the Policy Engine/Policy ones)', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, {
        createParams: false,
        policies: {
          'allow-reads': { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      }),
    );
    const template = Template.fromStack(testApp.testStack);

    template.resourceCountIs('AWS::SSM::Parameter', 0);
    // The underlying resources are still created - only the SSM parameters are suppressed.
    template.resourceCountIs('AWS::BedrockAgentCore::PolicyEngine', 1);
    template.resourceCountIs('AWS::BedrockAgentCore::Policy', 1);
    template.resourceCountIs('AWS::KMS::Key', 1);
  });

  test('createOutputs: false suppresses CfnOutputs for the module-created KMS key (and the Policy Engine/Policy ones)', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, {
        createOutputs: false,
        policies: {
          'allow-reads': { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      }),
    );
    const outputs = Template.fromStack(testApp.testStack).toJSON().Outputs;

    expect(outputs).toBeUndefined();
  });

  test('throws naming the policy when its cedarFile resolves to empty content', () => {
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, {
            policies: {
              'empty-policy': { cedarFile: EMPTY_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
        ),
    ).toThrow(/Policy "empty-policy" must define a non-empty Cedar statement/);
  });

  test('propagates the policy engine description and each policy description onto the resources', () => {
    new BedrockAgentcorePolicyL3Construct(
      testApp.testStack,
      'policy',
      baseProps(testApp, roleHelper, {
        policyEngine: { name: 'test-engine', description: 'Cedar authorization for gateway tool calls' },
        policies: {
          'allow-reads': {
            description: 'Permits read-only tool calls',
            cedarFile: CEDAR_FILE,
            enforcementMode: PolicyEnforcementMode.LOG_ONLY,
          },
        },
      }),
    );
    const template = Template.fromStack(testApp.testStack);

    template.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', {
      Description: 'Cedar authorization for gateway tool calls',
    });
    template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
      Description: 'Permits read-only tool calls',
    });
  });

  test('rejects a kmsKeyArn that is not a well-formed ARN (fails at synth, not deploy)', () => {
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, { kmsKeyArn: 'not-an-arn' }),
        ),
    ).toThrow();
  });

  test("rejects the raw, unresolved {{resolve:ssm:...}} placeholder text (only a real CDK token - which MDAA's config loader produces for an ssm-domain:/ssm-env: reference - is accepted; see the app-level diff test for that path)", () => {
    const literalUnresolvedPlaceholder = '{{resolve:ssm:/test-org/test-domain/shared/policy-engine/kms/arn}}';
    expect(
      () =>
        new BedrockAgentcorePolicyL3Construct(
          testApp.testStack,
          'policy',
          baseProps(testApp, roleHelper, { kmsKeyArn: literalUnresolvedPlaceholder }),
        ),
    ).toThrow(/ARNs must start with/);
  });

  describe('gatewayReference Cedar token substitution', () => {
    test('leaves a cedarFile with neither token unchanged, even without gatewayReference', () => {
      new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
        ...baseProps(testApp, roleHelper),
        policies: {
          p: { cedarFile: CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      });
      const template = Template.fromStack(testApp.testStack);
      template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
        Definition: { Cedar: { Statement: 'permit (principal, action, resource);\n' } },
      });
    });

    test('substitutes {{gateway_arn}} with gatewayReference.arn', () => {
      new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
        ...baseProps(testApp, roleHelper),
        gatewayReference: { arn: GATEWAY_ARN, moduleName: 'agent-gateway' },
        policies: {
          p: { cedarFile: GATEWAY_ARN_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      });
      const template = Template.fromStack(testApp.testStack);
      template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
        Definition: {
          Cedar: {
            Statement: `permit (principal, action, resource == AgentCore::Gateway::"${GATEWAY_ARN}");\n`,
          },
        },
      });
    });

    test('substitutes {{target:<key>}} with the exact name deriveGatewayTargetName assigns under the gateway module naming', () => {
      new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
        ...baseProps(testApp, roleHelper),
        gatewayReference: { arn: GATEWAY_ARN, moduleName: 'agent-gateway' },
        policies: {
          p: { cedarFile: TARGET_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
        },
      });
      const template = Template.fromStack(testApp.testStack);
      // The gateway module's naming differs from this construct's own only in moduleName - org/env/
      // domain are shared, matching what withModuleName('agent-gateway') re-derives.
      const expectedTargetName = 'test-org-test-env-test-domain-agent-gateway-scm';
      template.hasResourceProperties('AWS::BedrockAgentCore::Policy', {
        Definition: {
          Cedar: {
            Statement: Match.stringLikeRegexp(`.*AgentCore::Action::"${expectedTargetName}___create_branch".*`),
          },
        },
      });
    });

    test('throws when a cedarFile uses {{gateway_arn}} but gatewayReference is not configured', () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            policies: {
              p: { cedarFile: GATEWAY_ARN_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
      ).toThrow(/uses a \{\{gateway_arn\}\} or \{\{target:<key>\}\} token, but no gatewayReference/);
    });

    test('throws when a cedarFile uses {{target:<key>}} but gatewayReference is not configured', () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            policies: {
              p: { cedarFile: TARGET_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
      ).toThrow(/uses a \{\{gateway_arn\}\} or \{\{target:<key>\}\} token, but no gatewayReference/);
    });

    test("throws on a malformed/unrecognized token even when no canonical token matches (e.g. a typo'd case)", () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            policies: {
              p: { cedarFile: MALFORMED_TOKEN_ONLY_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
      ).toThrow(/contains an unrecognized token "\{\{gateway_ARN\}\}"/);
    });

    test.each(['arn:x"; permit', 'arn:x\\y', 'arn:x\ny'])(
      'throws when a literal gatewayReference.arn could break out of the Cedar string (%j)',
      arn => {
        expect(
          () =>
            new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
              ...baseProps(testApp, roleHelper),
              gatewayReference: { arn, moduleName: 'agent-gateway' },
              policies: {
                p: { cedarFile: GATEWAY_ARN_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
              },
            }),
        ).toThrow(/must not contain quotes, backslashes or newlines/);
      },
    );

    test('throws when gatewayReference.moduleName is empty', () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            gatewayReference: { arn: GATEWAY_ARN, moduleName: '' },
            policies: {
              p: { cedarFile: TARGET_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
      ).toThrow(/gatewayReference.arn and gatewayReference.moduleName must both be non-empty/);
    });

    test('lower-cases gatewayReference.moduleName when deriving target names', () => {
      const build = (moduleName: string) => {
        const app = new MdaaTestApp();
        new BedrockAgentcorePolicyL3Construct(app.testStack, 'policy', {
          ...baseProps(app, new MdaaRoleHelper(app.testStack, app.naming)),
          gatewayReference: { arn: GATEWAY_ARN, moduleName },
          policies: {
            p: { cedarFile: TARGET_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
          },
        });
        return JSON.stringify(Template.fromStack(app.testStack).toJSON());
      };
      expect(build('Agent-Gateway')).toEqual(build('agent-gateway'));
    });

    test('throws when gatewayReference.arn or moduleName is empty', () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            gatewayReference: { arn: '', moduleName: 'agent-gateway' },
            policies: {
              p: { cedarFile: GATEWAY_ARN_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
      ).toThrow(/gatewayReference.arn and gatewayReference.moduleName must both be non-empty/);
    });

    test('throws when a {{target:<key>}} token has an empty (or whitespace-only) key', () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            gatewayReference: { arn: GATEWAY_ARN, moduleName: 'agent-gateway' },
            policies: {
              p: { cedarFile: TARGET_EMPTY_KEY_TOKEN_CEDAR_FILE, enforcementMode: PolicyEnforcementMode.LOG_ONLY },
            },
          }),
      ).toThrow(/\{\{target:<key>\}\} token with an empty key/);
    });

    test('throws when an unrecognized token remains alongside a valid one after substitution', () => {
      expect(
        () =>
          new BedrockAgentcorePolicyL3Construct(testApp.testStack, 'policy', {
            ...baseProps(testApp, roleHelper),
            gatewayReference: { arn: GATEWAY_ARN, moduleName: 'agent-gateway' },
            policies: {
              p: {
                cedarFile: GATEWAY_ARN_TOKEN_WITH_LEFTOVER_CEDAR_FILE,
                enforcementMode: PolicyEnforcementMode.LOG_ONLY,
              },
            },
          }),
      ).toThrow(/still contains an unsubstituted token "\{\{bogus\}\}"/);
    });
  });
});
