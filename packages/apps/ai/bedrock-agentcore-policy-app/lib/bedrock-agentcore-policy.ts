/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAppConfigParserProps, MdaaCdkApp } from '@aws-mdaa/app';
import {
  BedrockAgentcorePolicyL3Construct,
  BedrockAgentcorePolicyL3ConstructProps,
} from '@aws-mdaa/bedrock-agentcore-policy-l3-construct';
import { MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { AppProps, Stack } from 'aws-cdk-lib';
import { BedrockAgentcorePolicyConfigParser } from './bedrock-agentcore-policy-config';

/**
 * MDAA CDK Application for deploying a Bedrock AgentCore Policy Engine and its Cedar policies.
 *
 * ```typescript
 * const app = new BedrockAgentcorePolicyApp();
 * app.generateStack();
 * ```
 */
export class BedrockAgentcorePolicyApp extends MdaaCdkApp {
  constructor(props: AppProps = {}) {
    super(props, MdaaCdkApp.parsePackageJson(`${__dirname}/../package.json`));
  }

  protected subGenerateResources(
    stack: Stack,
    l3ConstructProps: MdaaL3ConstructProps,
    parserProps: MdaaAppConfigParserProps,
  ) {
    const appConfig = new BedrockAgentcorePolicyConfigParser(stack, parserProps);

    const constructProps: BedrockAgentcorePolicyL3ConstructProps = {
      ...appConfig,
      ...l3ConstructProps,
    };

    new BedrockAgentcorePolicyL3Construct(stack, 'construct', constructProps);

    return [stack];
  }
}
