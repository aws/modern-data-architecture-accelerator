/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import { SagemakerProjectConfigParser } from '../lib/sagemaker-project-config';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Builds a minimal, schema-valid config whose profile environment deploymentOrder
 * can be set per test.
 */
function configWithDeploymentOrder(deploymentOrder: number): any {
  return {
    domainConfigSSMParam: '/test-ssm',
    projectProfiles: {
      'test-profile': {
        environments: {
          'custom-env': { deploymentOrder },
        },
      },
    },
  };
}

function parse(config: any): SagemakerProjectConfigParser {
  const app = new MdaaTestApp();
  return new SagemakerProjectConfigParser(app.testStack, {
    org: 'test-org',
    domain: 'test-domain',
    environment: 'test-env',
    module_name: 'test-module',
    naming: app.naming,
    rawConfig: config,
  });
}

describe('SagemakerProjectConfigParser schema-enforced validation', () => {
  // DataZone accepts a deploymentOrder from 0 to 16; without the schema bounds, an
  // out-of-range or fractional value would synthesize cleanly and fail at deploy time.
  it.each([0, 3, 16])('accepts deploymentOrder %p', deploymentOrder => {
    const parser = parse(configWithDeploymentOrder(deploymentOrder));
    expect(parser.projectProfiles?.['test-profile'].environments?.['custom-env'].deploymentOrder).toEqual(
      deploymentOrder,
    );
  });

  it.each([-1, 17, 2.5])('rejects deploymentOrder %p via the schema', deploymentOrder => {
    expect(() => parse(configWithDeploymentOrder(deploymentOrder))).toThrow(/shape errors/);
  });
});
