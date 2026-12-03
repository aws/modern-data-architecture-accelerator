/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAppConfigParserProps, MdaaCdkApp } from '@aws-mdaa/app';
import { NeptuneL3Construct, NeptuneL3ConstructProps } from '@aws-mdaa/neptune-l3-construct';
import { MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { AppProps, Stack } from 'aws-cdk-lib';
import { NeptuneConfigParser } from './neptune-config';

export class NeptuneCDKApp extends MdaaCdkApp {
  constructor(props: AppProps = {}) {
    super(props, MdaaCdkApp.parsePackageJson(`${__dirname}/../package.json`));
  }

  protected subGenerateResources(
    stack: Stack,
    l3ConstructProps: MdaaL3ConstructProps,
    parserProps: MdaaAppConfigParserProps,
  ) {
    const appConfig = new NeptuneConfigParser(stack, parserProps);

    const constructProps: NeptuneL3ConstructProps = {
      ...l3ConstructProps,
      clusters: appConfig.clusters,
    };

    new NeptuneL3Construct(stack, 'Neptune', constructProps);

    return [stack];
  }
}
