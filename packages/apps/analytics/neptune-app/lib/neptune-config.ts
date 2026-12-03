/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAppConfigParser, MdaaAppConfigParserProps, MdaaBaseConfigContents } from '@aws-mdaa/app';
import { ClusterConfig } from '@aws-mdaa/neptune-l3-construct';
import { Stack } from 'aws-cdk-lib';
import * as configSchema from './config-schema.json';

export interface NeptuneConfigContents extends MdaaBaseConfigContents {
  /**
   * The named map of Neptune clusters to create (map key is the cluster name).
   * Each cluster owns its own network placement, instances, security group, alarms, and associated roles.
   *
   * @minProperties 1
   */
  readonly clusters: { [clusterName: string]: ClusterConfig };
}

export class NeptuneConfigParser extends MdaaAppConfigParser<NeptuneConfigContents> {
  public readonly clusters: { [clusterName: string]: ClusterConfig };

  constructor(stack: Stack, props: MdaaAppConfigParserProps) {
    super(stack, props, configSchema);

    this.clusters = this.configContents.clusters;
  }
}
