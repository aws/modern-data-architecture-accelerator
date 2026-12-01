/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Aws, Fn } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { BedrockAgentcoreRuntimeL3Construct, BedrockAgentcoreRuntimeL3ConstructProps } from '../lib';

const INVOKER_ROLE = 'arn:aws:iam::123456789012:role/orchestrator-invoker';
const VPC_ID = 'vpc-0123456789abcdef0';
const NO_RESTRICTION_WARNING = /No principal restriction applies to this SigV4/;
const WILDCARD_ENDPOINT_WARNING = /The AgentCore VPC endpoint policy allows any principal/;

interface PolicyStatement {
  Sid: string;
  Effect: string;
  Principal: unknown;
  Action: string[];
  Resource: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

describe('BedrockAgentcoreRuntimeL3Construct resourcePolicy.allowPrincipals', () => {
  let testApp: MdaaTestApp;
  let roleHelper: MdaaRoleHelper;

  beforeEach(() => {
    testApp = new MdaaTestApp();
    roleHelper = new MdaaRoleHelper(testApp.testStack, testApp.naming);
  });

  const props = (
    overrides: Partial<BedrockAgentcoreRuntimeL3ConstructProps> = {},
  ): BedrockAgentcoreRuntimeL3ConstructProps => ({
    agentRuntimeName: 'principal-runtime',
    agentRuntimeArtifact: {
      containerConfiguration: {
        containerUri: '123456789012.dkr.ecr.us-east-1.amazonaws.com/my-runtime:latest',
      },
    },
    networkConfiguration: {
      vpcId: VPC_ID,
      securityGroups: ['sg-12345678'],
      subnets: ['subnet-12345678'],
    },
    naming: testApp.naming,
    roleHelper,
    ...overrides,
  });

  const build = (overrides: Partial<BedrockAgentcoreRuntimeL3ConstructProps> = {}) =>
    new BedrockAgentcoreRuntimeL3Construct(testApp.testStack, 'runtime-construct', props(overrides));

  /**
   * The policy document of a synthesized resource policy. A policy naming the runtime's ARN token synthesizes as an
   * `Fn::Join`; each intrinsic part is replaced by a quote-free rendering of itself so the joined text stays valid JSON.
   */
  const policyDocument = (policy: unknown): { Statement: PolicyStatement[] } => {
    if (typeof policy === 'string') {
      return JSON.parse(policy);
    }
    const join: unknown =
      typeof policy === 'object' && policy !== null && 'Fn::Join' in policy ? policy['Fn::Join'] : undefined;
    if (!isJoin(join)) {
      throw new Error(`Unexpected Policy value: ${JSON.stringify(policy)}`);
    }
    const [separator, parts] = join;
    const text = parts
      .map(part => (typeof part === 'string' ? part : `<${JSON.stringify(part).replace(/"/g, "'")}>`))
      .join(separator);
    return JSON.parse(text);
  };

  /** True for the `[separator, parts]` value of an `Fn::Join`. */
  const isJoin = (value: unknown): value is [string, unknown[]] =>
    Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && Array.isArray(value[1]);

  /** Every AgentCore resource policy in the stack, with its parsed statements. */
  const resourcePolicies = () => {
    const resources = Template.fromStack(testApp.testStack).findResources('AWS::BedrockAgentCore::ResourcePolicy');
    return Object.entries(resources).map(([logicalId, resource]) => ({
      logicalId,
      resourceArn: resource.Properties.ResourceArn,
      statements: policyDocument(resource.Properties.Policy).Statement,
      dependsOn: [resource.DependsOn ?? []].flat().map(String),
    }));
  };

  const runtimePolicy = () => {
    const found = resourcePolicies().filter(p => p.logicalId.startsWith('runtimeconstructResourcePolicy'));
    expect(found).toHaveLength(1);
    return found[0];
  };

  const warnings = (pattern: RegExp) =>
    Annotations.fromStack(testApp.testStack).findWarning('*', Match.stringLikeRegexp(pattern.source));

  describe('runtime resource policy', () => {
    test('names the listed role in the Allow and denies every other aws:PrincipalArn', () => {
      build({ enforceVpcOnly: true, resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] } });

      const statements = runtimePolicy().statements;
      const allow = statements.find(s => s.Sid === 'AllowVpcOnly');
      expect(allow?.Principal).toEqual({ AWS: [INVOKER_ROLE] });
      expect(allow?.Action).toEqual([
        'bedrock-agentcore:InvokeAgentRuntime',
        'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream',
      ]);
      const deny = statements.find(s => s.Sid === 'DenyUnlistedPrincipals');
      expect(deny).toMatchObject({
        Effect: 'Deny',
        Principal: '*',
        Action: ['bedrock-agentcore:InvokeAgentRuntime*'],
        Condition: {
          ArnNotEquals: { 'aws:PrincipalArn': [INVOKER_ROLE] },
          BoolIfExists: { 'aws:ViaAWSService': 'false' },
        },
      });
      expect(statements.map(s => s.Sid)).toEqual([
        'AllowVpcOnly',
        'DenyWrongVpc',
        'DenyNoVpc',
        'DenyUnlistedPrincipals',
      ]);
    });

    test('is rendered without enforceVpcOnly, carrying no VPC condition', () => {
      build({ resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] } });

      const policy = runtimePolicy();
      expect(policy.statements.map(s => s.Sid)).toEqual(['AllowListedPrincipals', 'DenyUnlistedPrincipals']);
      expect(JSON.stringify(policy.statements)).not.toContain('aws:SourceVpc');
      expect(policy.resourceArn).toEqual({
        'Fn::GetAtt': [expect.stringMatching(/Runtime/), 'AgentRuntimeArn'],
      });
    });

    test('carries ssm: references and tokens through to the Principal and the Deny', () => {
      const ssmRole = '{{resolve:ssm:/test-org/shared/generated-role/invoker/arn}}';
      const tokenRole = `arn:aws:iam::${Aws.ACCOUNT_ID}:role/pipeline`;
      build({ resourcePolicy: { allowPrincipals: [{ arn: ssmRole }, { arn: tokenRole }] } });

      const template = Template.fromStack(testApp.testStack);
      const resources = template.findResources('AWS::BedrockAgentCore::ResourcePolicy');
      const rendered = JSON.stringify(Object.values(resources).map(r => r.Properties.Policy));
      expect(rendered).toContain('{{resolve:ssm:/test-org/shared/generated-role/invoker/arn}}');
      expect(rendered).toContain('AWS::AccountId');
    });

    test('resolves a role named by name or id through the role lookup, into both policies', () => {
      build({
        resourcePolicy: { allowPrincipals: [{ name: 'orchestrator-invoker' }, { id: 'AROAEXAMPLEROLEID00001' }] },
      });

      const template = Template.fromStack(testApp.testStack);
      const lookups = Object.keys(template.findResources('AWS::CloudFormation::CustomResource')).filter(id =>
        id.includes('InvokePrincipal'),
      );
      expect(lookups).toHaveLength(2);
      // Each lookup's arn output, not its id or name, must be what the Allows and the Deny name.
      const arnOutputs = lookups.map(lookup => `<{'Fn::GetAtt':['${lookup}','arn']}>`);
      const policies = resourcePolicies();
      expect(policies).toHaveLength(2);
      for (const policy of policies) {
        const allow = policy.statements.find(s => s.Effect === 'Allow');
        expect(allow?.Principal).toEqual({ AWS: arnOutputs });
      }
      const deny = runtimePolicy().statements.find(s => s.Sid === 'DenyUnlistedPrincipals');
      expect(deny?.Condition?.ArnNotEquals).toEqual({ 'aws:PrincipalArn': arnOutputs });
    });

    test('is unchanged without the list: the VPC-only policy alone, with Principal "*"', () => {
      build({ enforceVpcOnly: true });

      const policies = resourcePolicies();
      expect(policies).toHaveLength(1);
      const statements = policies[0].statements;
      expect(statements.map(s => s.Sid)).toEqual(['AllowVpcOnly', 'DenyWrongVpc', 'DenyNoVpc']);
      expect(statements[0].Principal).toEqual('*');
      expect(statements[0].Action).toEqual([
        'bedrock-agentcore:InvokeAgentRuntime',
        'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream',
      ]);
    });

    test('is not created with neither enforceVpcOnly nor the list', () => {
      build();
      expect(resourcePolicies()).toHaveLength(0);
    });
  });

  describe('runtime endpoint resource policies', () => {
    test('grants the listed role invocation through the DEFAULT endpoint', () => {
      build({ resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] } });

      const endpointPolicies = resourcePolicies().filter(p => p.logicalId.includes('EndpointResourcePolicy'));
      expect(endpointPolicies).toHaveLength(1);
      const [defaultPolicy] = endpointPolicies;
      expect(defaultPolicy.resourceArn).toEqual({
        'Fn::Join': [
          '',
          [{ 'Fn::GetAtt': [expect.stringMatching(/Runtime/), 'AgentRuntimeArn'] }, '/runtime-endpoint/DEFAULT'],
        ],
      });
      expect(defaultPolicy.statements).toEqual([
        {
          Sid: 'AllowListedPrincipals',
          Effect: 'Allow',
          Principal: { AWS: [INVOKER_ROLE] },
          Action: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream'],
          Resource: expect.stringMatching(/AgentRuntimeArn.*\/runtime-endpoint\/DEFAULT$/),
        },
      ]);
      const runtimeLogicalId = Object.keys(
        Template.fromStack(testApp.testStack).findResources('AWS::BedrockAgentCore::Runtime'),
      )[0];
      expect(defaultPolicy.dependsOn).toContain(runtimeLogicalId);
    });

    test('also covers the named runtimeEndpoint when one is configured', () => {
      build({
        resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] },
        runtimeEndpoint: { name: 'orchestrator' },
      });

      const endpointPolicies = resourcePolicies().filter(p => p.logicalId.includes('EndpointResourcePolicy'));
      expect(endpointPolicies).toHaveLength(2);
      const named = endpointPolicies.find(p => p.logicalId.includes('RuntimeEndpointResourcePolicy'));
      expect(named?.resourceArn).toEqual({
        'Fn::GetAtt': [expect.stringMatching(/RuntimeEndpoint/), 'AgentRuntimeEndpointArn'],
      });
      expect(named?.statements).toEqual([
        {
          Sid: 'AllowListedPrincipals',
          Effect: 'Allow',
          Principal: { AWS: [INVOKER_ROLE] },
          Action: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream'],
          Resource: expect.stringMatching(/RuntimeEndpoint.*AgentRuntimeEndpointArn/),
        },
      ]);
    });

    test('are not created without the list, even with enforceVpcOnly and a named endpoint', () => {
      build({ enforceVpcOnly: true, runtimeEndpoint: { name: 'orchestrator' } });
      expect(resourcePolicies().filter(p => p.logicalId.includes('EndpointResourcePolicy'))).toHaveLength(0);
    });
  });

  describe('validation', () => {
    test('rejects the list on a runtime with authorizerConfiguration, naming both properties', () => {
      expect(() =>
        build({
          resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] },
          authorizerConfiguration: {
            customJwtAuthorizer: {
              discoveryUrl:
                'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_test/.well-known/openid-configuration',
              allowedAudience: ['client-id-1'],
            },
          },
        }),
      ).toThrow(/resourcePolicy\.allowPrincipals cannot be combined with authorizerConfiguration/);
    });

    test.each([
      [
        'an assumed-role session ARN',
        'arn:aws:sts::123456789012:assumed-role/orchestrator-invoker/session',
        /assumed-role session ARN/,
      ],
      ['a bare wildcard', '*', /contains a wildcard/],
      ['a wildcarded role name', 'arn:aws:iam::123456789012:role/orchestrator-*', /contains a wildcard/],
      ['an account root', 'arn:aws:iam::123456789012:root', /must be an IAM role ARN/],
      ['a role name without an ARN', 'orchestrator-invoker', /must be an IAM role ARN/],
      ['a literal that only looks like a resolved reference', 'resolved', /must be an IAM role ARN/],
      ['a token with text after it', `${Aws.ACCOUNT_ID}/orchestrator`, /must be an IAM role ARN/],
      [
        'an account root built from tokens',
        `arn:${Aws.PARTITION}:iam::${Aws.ACCOUNT_ID}:root`,
        /must be an IAM role ARN/,
      ],
      ['a wildcard around an ssm: reference', '{{resolve:ssm:/test/role/arn}}*', /contains a wildcard/],
      ['a user ARN', 'arn:aws:iam::123456789012:user/pipeline', /must be an IAM role ARN/],
    ])('rejects an arn that is %s', (_label, arn, message) => {
      expect(() => build({ resourcePolicy: { allowPrincipals: [{ arn }] } })).toThrow(message);
    });

    test('rejects a role reference that names no role', () => {
      expect(() => build({ resourcePolicy: { allowPrincipals: [{ refId: 'invoker' }] } })).toThrow(
        /resourcePolicy\.allowPrincipals\[0\] must name the role by arn, name or id/,
      );
    });

    test.each([
      ['a wildcarded name', { name: 'orchestrator-*' }, /\[0\]\.name contains a wildcard/],
      ['a wildcarded id', { id: 'AROA*' }, /\[0\]\.id contains a wildcard/],
      ['a name holding an ARN', { name: 'arn:aws:iam::123456789012:role/x' }, /\[0\]\.name must be a role name/],
      ['a name with a path', { name: 'service-role/orchestrator' }, /\[0\]\.name must be a role name/],
      ['an id that is not a role unique ID', { id: 'AIDAEXAMPLEUSERID0001' }, /\[0\]\.id must be a role unique ID/],
    ])('rejects %s', (_label, roleRef, message) => {
      expect(() => build({ resourcePolicy: { allowPrincipals: [roleRef] } })).toThrow(message);
    });

    test('rejects an empty list', () => {
      expect(() => build({ resourcePolicy: { allowPrincipals: [] } })).toThrow(
        /resourcePolicy\.allowPrincipals must name at least one/,
      );
    });

    test.each([
      ['a role ARN with a path', 'arn:aws:iam::123456789012:role/service-role/orchestrator-invoker'],
      ['a GovCloud role ARN', 'arn:aws-us-gov:iam::123456789012:role/orchestrator-invoker'],
      ['an ssm: reference', '{{resolve:ssm:/test-org/shared/generated-role/invoker/arn}}'],
    ])('accepts an arn that is %s', (_label, arn) => {
      expect(() => build({ resourcePolicy: { allowPrincipals: [{ arn }] } })).not.toThrow();
    });

    // A literal name holding ':' or '/', or a literal id that is not AROA..., is rejected; these resolve at deploy.
    test.each([
      ['a name from an ssm: reference', { name: '{{resolve:ssm:/test-org/shared/generated-role/invoker/name}}' }],
      ['an id from an ssm: reference', { id: '{{resolve:ssm:/test-org/shared/generated-role/invoker/id}}' }],
      ['an id from a CDK token', { id: Fn.importValue('InvokerRoleId') }],
    ])('accepts %s, skipping the literal shape check', (_label, roleRef) => {
      expect(() => build({ resourcePolicy: { allowPrincipals: [roleRef] } })).not.toThrow();
    });
  });

  describe('synth warnings', () => {
    test('warns that no principal restriction applies to a SigV4 runtime with no vpcEndpoint and no list', () => {
      build();
      expect(warnings(NO_RESTRICTION_WARNING)).toHaveLength(1);
    });

    test('does not warn once the list is set', () => {
      build({ resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] } });
      expect(warnings(NO_RESTRICTION_WARNING)).toHaveLength(0);
    });

    test('does not warn on a JWT runtime, whose callers have no IAM principal to list', () => {
      build({
        authorizerConfiguration: {
          customJwtAuthorizer: {
            discoveryUrl: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_test/.well-known/openid-configuration',
            allowedAudience: ['client-id-1'],
          },
        },
      });
      expect(warnings(NO_RESTRICTION_WARNING)).toHaveLength(0);
    });

    test('leaves an MDAA-created endpoint with a wildcard principal to the endpoint warning', () => {
      build({ networkConfiguration: { ...props().networkConfiguration, vpcEndpoint: {} } });
      expect(warnings(NO_RESTRICTION_WARNING)).toHaveLength(0);
      expect(warnings(WILDCARD_ENDPOINT_WARNING)).toHaveLength(1);
    });

    test('still warns about a wildcard endpoint principal with the list, since the endpoint serves other runtimes', () => {
      build({
        networkConfiguration: { ...props().networkConfiguration, vpcEndpoint: {} },
        resourcePolicy: { allowPrincipals: [{ arn: INVOKER_ROLE }] },
      });
      expect(warnings(WILDCARD_ENDPOINT_WARNING)).toHaveLength(1);
      expect(warnings(NO_RESTRICTION_WARNING)).toHaveLength(0);
    });
  });
});
