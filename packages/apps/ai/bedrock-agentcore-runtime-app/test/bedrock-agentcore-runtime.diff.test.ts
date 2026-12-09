/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe } from '@jest/globals';
import { baselineDiffTestApp, Create } from '@aws-mdaa/testing';
import { BedrockAgentcoreRuntimeApp } from '../lib';
import * as path from 'path';

describe('Bedrock Agentcore Runtime Baseline Diff Tests', () => {
  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Comprehensive',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-comprehensive.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-main',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Codepath',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-codepath.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-codepath',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Minimal',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-minimal.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-minimal',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Model Scoped',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-model-scoped.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-model-scoped',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Guardrail',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-guardrail.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-guardrail',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Resource Policy',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-resource-policy.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-resource-policy',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Invoke Principals',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-invoke-principals.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-invoke-principals',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Alarms Existing Topic',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-alarms-existing-topic.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-alarms-existing-topic',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Auto Contain',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-auto-contain.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-auto-contain',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Auto Contain Signals Only',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(
              __dirname,
              '..',
              'sample_configs',
              'sample-config-auto-contain-signals-only.yaml',
            ),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-auto-contain-signals-only',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Cognito',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-cognito.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-cognito',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Cognito Hosted UI',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-cognito-hosted-ui.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-cognito-hosted-ui',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );

  baselineDiffTestApp(
    'Bedrock Agentcore Runtime Cognito OIDC Federation',
    Create.appProvider(
      context => {
        const moduleApp = new BedrockAgentcoreRuntimeApp({
          context: {
            ...context,
            module_configs: path.join(__dirname, '..', 'sample_configs', 'sample-config-cognito-oidc.yaml'),
          },
        });
        moduleApp.generateStack();
        return moduleApp;
      },
      {
        module_name: 'test-bedrock-agentcore-runtime-cognito-oidc',
        org: 'test-org',
        env: 'test-env',
        domain: 'test-domain',
      },
    ),
  );
});
