/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe } from '@jest/globals';
import { baselineDiffTestApp, Create } from '@aws-mdaa/testing';
import * as path from 'node:path';
import { BedrockAgentcorePolicyApp } from '../lib/bedrock-agentcore-policy';

describe('Bedrock AgentCore Policy Baseline Diff Tests', () => {
  baselineDiffTestApp(
    'Bedrock AgentCore Policy Minimal',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcorePolicyApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-minimal.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-agentcore-policy-minimal',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock AgentCore Policy kmsKeyArn ssm-domain reference',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcorePolicyApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, 'fixtures', 'kms-key-arn-ssm-reference.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-agentcore-policy-ssm-kms',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock AgentCore Policy Comprehensive',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcorePolicyApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-comprehensive.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-agentcore-policy-comprehensive',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );
});
