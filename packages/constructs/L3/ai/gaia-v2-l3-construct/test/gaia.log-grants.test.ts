/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaRoleHelper } from '@aws-mdaa/iam-role-helper';
import { MdaaLambdaFunction } from '@aws-mdaa/lambda-constructs';
import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  MdaaTestApp,
} from '@aws-mdaa/testing';
import { Template } from 'aws-cdk-lib/assertions';
import { GAIAL3Construct, WebSocketApiProps } from '../lib';

const MODEL_ID = 'anthropic.claude-3-sonnet-20240229-v1:0';

// The WebSocket data sources are mutually exclusive, so each gets its own synth.
const DATA_SOURCES: [string, WebSocketApiProps, string][] = [
  [
    'Bedrock RAG',
    { bedrockRagDataSource: { modelId: MODEL_ID, lambdaRole: { id: 'generated-role-id:rag' } } },
    'bedrock-rag-handler',
  ],
  [
    'Bedrock InvokeModel',
    { invokeModelDataSource: { modelId: MODEL_ID, lambdaRole: { id: 'generated-role-id:invoke' } } },
    'bedrock-invoke-model',
  ],
];

type NamingFor = (typeof LAMBDA_LOG_GRANT_TEST_NAMINGS)[number][1];

function synthGaia(namingFor: NamingFor, webSocketApi: WebSocketApiProps) {
  const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
  const naming = namingFor(testApp);
  new GAIAL3Construct(testApp.testStack, 'teststack', {
    gaia: {
      waf: { skipGlobalDefaultWaf: true },
      dataAdminRoles: [{ name: 'test-admin' }],
      restApi: { restApiDomainName: 'rest-api-domain', hostedZoneName: 'test' },
      bedrock: { knowledgeBaseId: 'knowledgeBaseId' },
      webSocketApi,
      vpc: { vpcId: 'XXXXXXXX', appSubnets: ['subnet1'] },
      auth: { cognitoDomain: 'some-unique-pool-domain-name' },
      userFeedback: { reasons: ['accuracy'] },
    },
    roleHelper: new MdaaRoleHelper(testApp.testStack, naming),
    naming,
  });
  return { naming, template: Template.fromStack(testApp.testStack).toJSON() };
}

describe.each(LAMBDA_LOG_GRANT_TEST_NAMINGS)('GAIA log-write grants with %s', (_label, namingFor) => {
  test.each(DATA_SOURCES)(
    'every grant matches its Lambda with the %s data source, past the 64-character name cap',
    (_dataSource, webSocketApi, dataSourceFunctionName) => {
      const { naming, template } = synthGaia(namingFor, webSocketApi);

      for (const functionName of [dataSourceFunctionName, 'rest-api-handler']) {
        const resolvedName = MdaaLambdaFunction.resolveFunctionName(naming, functionName);
        expect(JSON.stringify(template)).toContain(`"FunctionName":"${resolvedName}"`);
        expect(JSON.stringify(template)).toContain(`/aws/lambda/${resolvedName}*`);
      }
      expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
    },
  );
});
