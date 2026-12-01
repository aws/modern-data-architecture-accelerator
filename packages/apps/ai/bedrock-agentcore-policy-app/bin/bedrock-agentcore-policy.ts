#!/usr/bin/env node
/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Entry point for the MDAA Bedrock AgentCore Policy CDK Application.
 * Usage:
 *   cdk deploy --app "npx ts-node bin/bedrock-agentcore-policy.ts" --context config=path/to/config.yaml
 */

import { BedrockAgentcorePolicyApp } from '../lib/bedrock-agentcore-policy';

new BedrockAgentcorePolicyApp().generateStack();
