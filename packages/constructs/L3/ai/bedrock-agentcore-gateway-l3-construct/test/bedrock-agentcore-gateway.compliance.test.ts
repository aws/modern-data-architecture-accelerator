/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { PolicyEnforcementMode, PolicyValidationMode } from '@aws-mdaa/bedrock-constructs';
import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaTestApp } from '@aws-mdaa/testing';
import { Key } from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { BedrockAgentcoreGatewayL3Construct, GatewayExceptionLevel, GatewayPolicyEngineMode } from '../lib';

// Interceptor functions are deployed via the shared LambdaFunctionL3Construct (Code.fromAsset).
// Redirect fromAsset to this test dir so no on-disk fixture is needed.
const originalFromAsset = lambda.Code.fromAsset.bind(lambda.Code);
jest.spyOn(lambda.Code, 'fromAsset').mockImplementation(() => originalFromAsset(__dirname));

describe('BedrockAgentcoreGatewayL3Construct Compliance Tests', () => {
  describe('Basic CUSTOM_JWT gateway', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-jwt-gateway', {
      gatewayName: 'compliant-jwt-gateway',
      authorizerConfiguration: {
        customJwt: {
          discoveryUrl: 'https://example.com/.well-known/openid-configuration',
          allowedAudience: ['my-audience'],
        },
      },
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('AWS_IAM gateway', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-iam-gateway', {
      gatewayName: 'compliant-iam-gateway',
      authorizerConfiguration: {},
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with interceptors and semantic search', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-full-gateway', {
      gatewayName: 'compliant-full-gateway',
      authorizerConfiguration: {
        customJwt: {
          discoveryUrl: 'https://example.com/.well-known/openid-configuration',
          allowedClients: ['client-1'],
        },
      },
      protocolConfiguration: {
        searchType: 'SEMANTIC',
        instructions: 'Use these tools',
        supportedVersions: ['2025-06-18'],
      },
      exceptionLevel: GatewayExceptionLevel.DEBUG,
      interceptors: [
        {
          interceptionPoints: ['REQUEST'],
          passRequestHeaders: true,
          lambdaFunction: {
            functionName: 'req-interceptor',
            srcDir: __dirname,
            handler: 'index.handler',
            runtime: 'python3.14',
            roleArn: 'arn:aws:iam::123456789012:role/interceptor-fn-role',
          },
        },
        {
          interceptionPoints: ['RESPONSE'],
          lambdaFunction: {
            functionName: 'res-interceptor',
            srcDir: __dirname,
            handler: 'index.handler',
            runtime: 'python3.14',
            roleArn: 'arn:aws:iam::123456789012:role/interceptor-fn-role',
          },
        },
      ],
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with a by-ref (lambdaArn) interceptor', () => {
    // The by-ref interceptor path deploys no function; it wires the gateway to an existing ARN and
    // grants scoped lambda:InvokeFunction via the same buildScopedInvokePolicy (with its
    // AwsSolutions-IAM4 suppression) as the inline path. Validate that this shared policy raises no
    // unsuppressed cdk-nag findings when the interceptor is supplied by ARN.
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-byref-interceptor-gateway', {
      gatewayName: 'compliant-byref-interceptor-gateway',
      authorizerConfiguration: {},
      interceptors: [
        {
          interceptionPoints: ['REQUEST'],
          lambdaArn: 'arn:test-partition:lambda:test-region:111111111111:function:already-deployed-interceptor',
        },
      ],
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with a Lambda target', () => {
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-target-gateway', {
      gatewayName: 'compliant-target-gateway',
      authorizerConfiguration: {},
      targets: {
        weather: {
          targetConfiguration: {
            lambda: {
              lambdaArn: 'arn:test-partition:lambda:test-region:111111111111:function:weather',
              toolSchema: {
                inlinePayload: [
                  {
                    name: 'getWeather',
                    description: 'Returns the weather for a city',
                    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
                  },
                ],
              },
            },
          },
        },
      },
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with an S3 tool-schema target', () => {
    // The S3 tool-schema path (bucket owner defaulted to the deploying account by the L2). Validate
    // it against the cdk-nag rulesets alongside the inline-schema variant above.
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-s3-target-gateway', {
      gatewayName: 'compliant-s3-target-gateway',
      authorizerConfiguration: {},
      targets: {
        catalog: {
          targetConfiguration: {
            lambda: {
              lambdaArn: 'arn:test-partition:lambda:test-region:111111111111:function:catalog',
              toolSchema: { s3: { uri: 's3://schemas/catalog.json' } },
            },
          },
        },
      },
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with a custom log-delivery retention', () => {
    // The default CMK-encrypted vended log-delivery pipeline is on for every scenario above; this
    // block exercises a finite custom retention (90 days) and confirms the delivery resources plus
    // the CMK log-delivery grants raise no unsuppressed cdk-nag findings.
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-logdelivery-gateway', {
      gatewayName: 'compliant-logdelivery-gateway',
      authorizerConfiguration: {},
      logDelivery: { logRetentionDays: 90 },
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with a policy engine attached', () => {
    // Exercises the GatewayPolicyEngineAccessPolicy managed policy (scoped AuthorizeAction,
    // PartiallyAuthorizeActions, GetPolicyEngine grants) added when policyEngine is set.
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-policy-engine-gateway', {
      gatewayName: 'compliant-policy-engine-gateway',
      authorizerConfiguration: {},
      policyEngine: {
        policyEngineArn: 'arn:test-partition:bedrock-agentcore:test-region:111111111111:policy-engine/tool-authz',
        mode: GatewayPolicyEngineMode.LOG_ONLY,
        kmsKeyArn: 'arn:test-partition:kms:test-region:111111111111:key/a1b2c3d4-56ef-78ab-90cd-1234567890ef',
      },
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });

  describe('Gateway with an inline policy engine and policies', () => {
    // cdk-nag over a gateway with an inline engine, its access policy and an ACTIVE policy. The
    // engine, policy and grant contents are asserted in the gateway L3 unit tests ('inline policy engine').
    const testApp = new MdaaTestApp();
    const stack = testApp.testStack;
    new BedrockAgentcoreGatewayL3Construct(stack, 'compliant-inline-policy-gateway', {
      gatewayName: 'compliant-inline-policy-gateway',
      authorizerConfiguration: {},
      targets: {
        weather: {
          targetConfiguration: {
            lambda: {
              lambdaArn: 'arn:test-partition:lambda:test-region:test-account:function:weather',
              toolSchema: {
                inlinePayload: [{ name: 'tool', description: 'a tool', inputSchema: { type: 'object' } }],
              },
            },
          },
        },
      },
      policyEngine: {
        mode: GatewayPolicyEngineMode.ENFORCE,
        policies: {
          'allow-weather': {
            cedarFile: `${__dirname}/fixtures/permit-tokens.cedar`,
            enforcementMode: PolicyEnforcementMode.ACTIVE,
            validationMode: PolicyValidationMode.FAIL_ON_ANY_FINDINGS,
          },
        },
      },
      kmsKey: new Key(stack, 'GwKey', { enableKeyRotation: true }),
      naming: testApp.naming,
      roleHelper: new MdaaRoleHelper(stack, testApp.naming),
    });

    testApp.checkCdkNagCompliance(stack);
  });
});
