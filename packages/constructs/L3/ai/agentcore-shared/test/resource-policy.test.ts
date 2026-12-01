/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  ALL_RUNTIME_INVOKE_ACTIONS,
  createAgentCoreEndpointResourcePolicy,
  createAgentCoreResourcePolicy,
  DEFAULT_ALLOW_ACTIONS,
  DEFAULT_GATEWAY_ACTIONS,
} from '../lib';

const TEST_RESOURCE_ARN = `arn:aws:bedrock-agentcore:test-region:test-account:runtime/my-runtime`;
const TEST_VPC_ID = 'vpc-0123456789abcdef0';

// Literal action names and Sids, written out rather than imported from the library, so these tests
// pin the rendered policy: widening a library constant fails them instead of widening with it.
const INVOKE = 'bedrock-agentcore:InvokeAgentRuntime';
const INVOKE_WEBSOCKET = 'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream';
const INVOKE_COMMAND = 'bedrock-agentcore:InvokeAgentRuntimeCommand';
const INVOKE_WILDCARD = 'bedrock-agentcore:InvokeAgentRuntime*';
const INVOKE_GATEWAY = 'bedrock-agentcore:InvokeGateway';
const ALLOW_SID = 'AllowVpcOnly';
const DENY_SIDS = ['DenyWrongVpc', 'DenyNoVpc'];

type PolicyStatement = { Sid: string; Effect: string; Action: string[]; Resource: string };

const getStatements = (app: MdaaTestApp): PolicyStatement[] => {
  const resources = Template.fromStack(app.testStack).findResources('AWS::BedrockAgentCore::ResourcePolicy');
  return JSON.parse(Object.values(resources)[0].Properties.Policy).Statement;
};
const statement = (app: MdaaTestApp, sid: string) => getStatements(app).find(s => s.Sid === sid);

describe('createAgentCoreResourcePolicy', () => {
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  test('should create native AWS::BedrockAgentCore::ResourcePolicy resource', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
    });

    const template = Template.fromStack(testApp.testStack);
    template.resourceCountIs('AWS::BedrockAgentCore::ResourcePolicy', 1);
  });

  test('should not create a Lambda-backed custom resource, Lambda, or role', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
    });

    const template = Template.fromStack(testApp.testStack);
    template.resourceCountIs('Custom::AgentCoreResourcePolicy', 0);
    template.resourceCountIs('AWS::Lambda::Function', 0);
    template.resourceCountIs('AWS::IAM::Role', 0);
  });

  test('should pass policy document with VPC-only Allow and explicit Deny statements', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
    });

    const template = Template.fromStack(testApp.testStack);
    template.hasResourceProperties('AWS::BedrockAgentCore::ResourcePolicy', {
      ResourceArn: TEST_RESOURCE_ARN,
      Policy: Match.serializedJson(
        Match.objectLike({
          Version: '2012-10-17',
          Statement: [
            Match.objectLike({
              Sid: 'AllowVpcOnly',
              Effect: 'Allow',
              Principal: '*',
              Action: [
                'bedrock-agentcore:InvokeAgentRuntime',
                'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream',
              ],
              Resource: TEST_RESOURCE_ARN,
              Condition: {
                StringEquals: {
                  'aws:SourceVpc': TEST_VPC_ID,
                },
              },
            }),
            Match.objectLike({
              Sid: 'DenyWrongVpc',
              Effect: 'Deny',
              Principal: '*',
              Action: ['bedrock-agentcore:InvokeAgentRuntime*'],
              Resource: TEST_RESOURCE_ARN,
              Condition: {
                StringNotEqualsIfExists: {
                  'aws:SourceVpc': TEST_VPC_ID,
                },
                Null: {
                  'aws:SourceVpc': 'false',
                },
                BoolIfExists: {
                  'aws:ViaAWSService': 'false',
                },
              },
            }),
            Match.objectLike({
              Sid: 'DenyNoVpc',
              Effect: 'Deny',
              Principal: '*',
              Action: ['bedrock-agentcore:InvokeAgentRuntime*'],
              Resource: TEST_RESOURCE_ARN,
              Condition: {
                Null: {
                  'aws:SourceVpc': 'true',
                },
                BoolIfExists: {
                  'aws:ViaAWSService': 'false',
                },
              },
            }),
          ],
        }),
      ),
    });
  });

  test('explicit Deny statements exempt AWS service-to-service traffic', () => {
    // Both Denies must carry the aws:ViaAWSService=false guard: AWS services
    // invoking on the customer's behalf do not traverse the customer VPC
    // endpoint, so without the exemption the Denies would block them.
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
    });

    const template = Template.fromStack(testApp.testStack);
    const resources = template.findResources('AWS::BedrockAgentCore::ResourcePolicy');
    const policyJson = JSON.parse(Object.values(resources)[0].Properties.Policy);
    const denyStatements = policyJson.Statement.filter((s: { Effect: string }) => s.Effect === 'Deny');
    expect(denyStatements).toHaveLength(2);
    for (const deny of denyStatements) {
      expect(deny.Condition.BoolIfExists).toEqual({ 'aws:ViaAWSService': 'false' });
    }
  });

  describe('action lists', () => {
    const create = (lists: { denyActions?: string[]; allowActions?: string[] } = {}) =>
      createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
        resourceArn: TEST_RESOURCE_ARN,
        vpcId: TEST_VPC_ID,
        ...lists,
      });

    test('Allow grants only HTTP and WebSocket invocation by default', () => {
      create();

      expect(statement(testApp, ALLOW_SID)?.Action).toEqual([INVOKE, INVOKE_WEBSOCKET]);
      expect(DEFAULT_ALLOW_ACTIONS).toEqual([INVOKE, INVOKE_WEBSOCKET]);
    });

    test.each([
      INVOKE_COMMAND,
      'bedrock-agentcore:InvokeAgentRuntimeCommandShell',
      'bedrock-agentcore:InvokeAgentRuntimeForUser',
      'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStreamForUser',
      INVOKE_WILDCARD,
    ])('Allow does not grant %s by default', action => {
      create();

      expect(statement(testApp, ALLOW_SID)?.Action).not.toContain(action);
    });

    test('both Denies keep the invoke wildcard by default', () => {
      create();

      for (const sid of DENY_SIDS) {
        expect(statement(testApp, sid)?.Action).toEqual([INVOKE_WILDCARD]);
      }
      expect(ALL_RUNTIME_INVOKE_ACTIONS).toEqual([INVOKE_WILDCARD]);
    });

    test('default action lists are frozen, so an importer cannot widen later policies', () => {
      expect(Object.isFrozen(ALL_RUNTIME_INVOKE_ACTIONS)).toBe(true);
      expect(Object.isFrozen(DEFAULT_ALLOW_ACTIONS)).toBe(true);
      expect(Object.isFrozen(DEFAULT_GATEWAY_ACTIONS)).toBe(true);
    });

    test('allowActions sets only the Allow', () => {
      create({ allowActions: [INVOKE] });

      expect(statement(testApp, ALLOW_SID)?.Action).toEqual([INVOKE]);
      for (const sid of DENY_SIDS) {
        expect(statement(testApp, sid)?.Action).toEqual([INVOKE_WILDCARD]);
      }
    });

    test('copies of the library defaults render the default policy', () => {
      create({ denyActions: [...ALL_RUNTIME_INVOKE_ACTIONS], allowActions: [...DEFAULT_ALLOW_ACTIONS] });

      expect(statement(testApp, ALLOW_SID)?.Action).toEqual([INVOKE, INVOKE_WEBSOCKET]);
      for (const sid of DENY_SIDS) {
        expect(statement(testApp, sid)?.Action).toEqual([INVOKE_WILDCARD]);
      }
    });

    test('allowActions and denyActions set the Allow and the Denies separately', () => {
      create({ denyActions: [INVOKE, INVOKE_COMMAND], allowActions: [INVOKE] });

      expect(statement(testApp, ALLOW_SID)?.Action).toEqual([INVOKE]);
      for (const sid of DENY_SIDS) {
        expect(statement(testApp, sid)?.Action).toEqual([INVOKE, INVOKE_COMMAND]);
      }
    });

    test('uses custom actions in all statements when both lists name the same action', () => {
      const gatewayArn = 'arn:aws:bedrock-agentcore:test-region:test-account:gateway/my-gateway';
      createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
        resourceArn: gatewayArn,
        vpcId: TEST_VPC_ID,
        denyActions: [INVOKE_GATEWAY],
        allowActions: [INVOKE_GATEWAY],
      });

      const statements = getStatements(testApp);
      expect(statements).toHaveLength(3);
      for (const s of statements) {
        expect(s.Action).toEqual([INVOKE_GATEWAY]);
        expect(s.Resource).toEqual(gatewayArn);
      }
    });

    test('a case-insensitive match against a Deny wildcard counts as covered', () => {
      create({ denyActions: [INVOKE_WILDCARD], allowActions: ['bedrock-agentcore:invokeagentruntime'] });

      expect(statement(testApp, ALLOW_SID)?.Action).toEqual(['bedrock-agentcore:invokeagentruntime']);
    });

    describe('rejected at synth', () => {
      test('denyActions without allowActions, so widening the Denies cannot widen the Allow', () => {
        expect(() => create({ denyActions: [INVOKE_WILDCARD] })).toThrow(
          'allowActions is required when denyActions is set',
        );
      });

      test('an empty allowActions', () => {
        expect(() => create({ allowActions: [] })).toThrow('denyActions and allowActions must be non-empty');
      });

      test('an empty denyActions', () => {
        expect(() => create({ denyActions: [], allowActions: [INVOKE] })).toThrow(
          'denyActions and allowActions must be non-empty',
        );
      });

      test('an Allow action the default Denies do not cover', () => {
        expect(() => create({ allowActions: [INVOKE_GATEWAY] })).toThrow(
          `allowActions ${INVOKE_GATEWAY} not covered by denyActions`,
        );
      });

      test('an Allow wildcard broader than the Deny wildcard', () => {
        expect(() => create({ denyActions: [INVOKE_WILDCARD], allowActions: ['bedrock-agentcore:Invoke*'] })).toThrow(
          'not covered by denyActions',
        );
      });

      test('an Allow action an exact Deny list leaves out', () => {
        expect(() => create({ denyActions: [INVOKE], allowActions: [INVOKE, INVOKE_COMMAND] })).toThrow(
          `allowActions ${INVOKE_COMMAND} not covered by denyActions`,
        );
      });
    });
  });
});

describe('createAgentCoreResourcePolicy with allowPrincipals', () => {
  const INVOKER_ROLE = 'arn:aws:iam::123456789012:role/orchestrator-invoker';
  const OTHER_ROLE = 'arn:aws:iam::123456789012:role/pipeline';
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  const policyOf = (stack: MdaaTestApp['testStack']) => {
    const resources = Template.fromStack(stack).findResources('AWS::BedrockAgentCore::ResourcePolicy');
    return JSON.parse(Object.values(resources)[0].Properties.Policy);
  };

  test('names the listed principals in the VPC Allow, granting only HTTP and WebSocket invoke', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
      allowPrincipals: [INVOKER_ROLE],
    });

    const allow = policyOf(testApp.testStack).Statement.find((s: { Sid: string }) => s.Sid === 'AllowVpcOnly');
    expect(allow).toEqual({
      Sid: 'AllowVpcOnly',
      Effect: 'Allow',
      Principal: { AWS: [INVOKER_ROLE] },
      Action: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream'],
      Resource: TEST_RESOURCE_ARN,
      Condition: { StringEquals: { 'aws:SourceVpc': TEST_VPC_ID } },
    });
  });

  test('denies every invoke action to any principal not on the list, exempting AWS service calls', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
      allowPrincipals: [INVOKER_ROLE, OTHER_ROLE],
    });

    const statements = policyOf(testApp.testStack).Statement;
    expect(statements.map((s: { Sid: string }) => s.Sid)).toEqual([
      'AllowVpcOnly',
      'DenyWrongVpc',
      'DenyNoVpc',
      'DenyUnlistedPrincipals',
    ]);
    expect(statements[3]).toEqual({
      Sid: 'DenyUnlistedPrincipals',
      Effect: 'Deny',
      Principal: '*',
      Action: ['bedrock-agentcore:InvokeAgentRuntime*'],
      Resource: TEST_RESOURCE_ARN,
      Condition: {
        ArnNotEquals: { 'aws:PrincipalArn': [INVOKER_ROLE, OTHER_ROLE] },
        BoolIfExists: { 'aws:ViaAWSService': 'false' },
      },
    });
  });

  test('keeps the VPC Denies over every invoke action when principals are listed', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      vpcId: TEST_VPC_ID,
      allowPrincipals: [INVOKER_ROLE],
    });

    const statements = policyOf(testApp.testStack).Statement;
    for (const sid of ['DenyWrongVpc', 'DenyNoVpc']) {
      const deny = statements.find((s: { Sid: string }) => s.Sid === sid);
      expect(deny.Principal).toEqual('*');
      expect(deny.Action).toEqual(['bedrock-agentcore:InvokeAgentRuntime*']);
    }
  });

  test('renders only the principal statements when no VPC is given', () => {
    createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
      resourceArn: TEST_RESOURCE_ARN,
      allowPrincipals: [INVOKER_ROLE],
    });

    const policy = policyOf(testApp.testStack);
    expect(policy.Statement.map((s: { Sid: string }) => s.Sid)).toEqual([
      'AllowListedPrincipals',
      'DenyUnlistedPrincipals',
    ]);
    expect(policy.Statement[0]).toEqual({
      Sid: 'AllowListedPrincipals',
      Effect: 'Allow',
      Principal: { AWS: [INVOKER_ROLE] },
      Action: [...DEFAULT_ALLOW_ACTIONS],
      Resource: TEST_RESOURCE_ARN,
    });
    expect(JSON.stringify(policy)).not.toContain('aws:SourceVpc');
  });

  test('renders the VPC-only policy unchanged when allowPrincipals is empty or absent', () => {
    const expected = {
      Version: '2012-10-17',
      Statement: [
        {
          Sid: 'AllowVpcOnly',
          Effect: 'Allow',
          Principal: '*',
          Action: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream'],
          Resource: TEST_RESOURCE_ARN,
          Condition: { StringEquals: { 'aws:SourceVpc': TEST_VPC_ID } },
        },
        {
          Sid: 'DenyWrongVpc',
          Effect: 'Deny',
          Principal: '*',
          Action: ['bedrock-agentcore:InvokeAgentRuntime*'],
          Resource: TEST_RESOURCE_ARN,
          Condition: {
            StringNotEqualsIfExists: { 'aws:SourceVpc': TEST_VPC_ID },
            Null: { 'aws:SourceVpc': 'false' },
            BoolIfExists: { 'aws:ViaAWSService': 'false' },
          },
        },
        {
          Sid: 'DenyNoVpc',
          Effect: 'Deny',
          Principal: '*',
          Action: ['bedrock-agentcore:InvokeAgentRuntime*'],
          Resource: TEST_RESOURCE_ARN,
          Condition: {
            Null: { 'aws:SourceVpc': 'true' },
            BoolIfExists: { 'aws:ViaAWSService': 'false' },
          },
        },
      ],
    };
    for (const allowPrincipals of [undefined, []]) {
      const app = new MdaaTestApp();
      createAgentCoreResourcePolicy(app.testStack, 'TestPolicy', {
        resourceArn: TEST_RESOURCE_ARN,
        vpcId: TEST_VPC_ID,
        allowPrincipals,
      });
      expect(policyOf(app.testStack)).toEqual(expected);
    }
  });

  test.each([
    ['both action lists', { denyActions: [...DEFAULT_GATEWAY_ACTIONS], allowActions: [...DEFAULT_GATEWAY_ACTIONS] }],
    ['denyActions alone', { denyActions: [...ALL_RUNTIME_INVOKE_ACTIONS] }],
    ['allowActions alone', { allowActions: [...DEFAULT_ALLOW_ACTIONS] }],
  ])('throws when %s is combined with principals', (_label, actionLists) => {
    expect(() =>
      createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', {
        resourceArn: TEST_RESOURCE_ARN,
        vpcId: TEST_VPC_ID,
        ...actionLists,
        allowPrincipals: [INVOKER_ROLE],
      }),
    ).toThrow('denyActions and allowActions cannot be combined with allowPrincipals');
  });

  test('throws when neither a VPC nor principals are given', () => {
    expect(() =>
      createAgentCoreResourcePolicy(testApp.testStack, 'TestPolicy', { resourceArn: TEST_RESOURCE_ARN }),
    ).toThrow('at least one of vpcId and allowPrincipals is required');
  });
});

describe('createAgentCoreEndpointResourcePolicy', () => {
  const ENDPOINT_ARN = `${TEST_RESOURCE_ARN}/runtime-endpoint/DEFAULT`;
  const INVOKER_ROLE = 'arn:aws:iam::123456789012:role/orchestrator-invoker';
  let testApp: MdaaTestApp;

  beforeEach(() => {
    testApp = new MdaaTestApp();
  });

  test('grants the listed principals HTTP and WebSocket invoke on the endpoint, and nothing else', () => {
    createAgentCoreEndpointResourcePolicy(testApp.testStack, 'EndpointPolicy', {
      endpointArn: ENDPOINT_ARN,
      allowPrincipals: [INVOKER_ROLE],
    });

    const template = Template.fromStack(testApp.testStack);
    template.resourceCountIs('AWS::BedrockAgentCore::ResourcePolicy', 1);
    template.hasResourceProperties('AWS::BedrockAgentCore::ResourcePolicy', {
      ResourceArn: ENDPOINT_ARN,
      Policy: Match.serializedJson({
        Version: '2012-10-17',
        Statement: [
          {
            Sid: 'AllowListedPrincipals',
            Effect: 'Allow',
            Principal: { AWS: [INVOKER_ROLE] },
            Action: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:InvokeAgentRuntimeWithWebSocketStream'],
            Resource: ENDPOINT_ARN,
          },
        ],
      }),
    });
  });

  test('throws on an empty principal list', () => {
    expect(() =>
      createAgentCoreEndpointResourcePolicy(testApp.testStack, 'EndpointPolicy', {
        endpointArn: ENDPOINT_ARN,
        allowPrincipals: [],
      }),
    ).toThrow('allowPrincipals must name at least one principal');
  });
});
