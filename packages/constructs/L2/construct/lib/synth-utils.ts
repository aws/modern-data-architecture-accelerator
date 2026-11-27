/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Token } from 'aws-cdk-lib';

// The value CDK returns for an SSM parameter lookup before the lookup has run.
const SSM_LOOKUP_PLACEHOLDER_PREFIX = 'dummy-value-for-';

/**
 * Whether a value is unknown at synth time, so its format cannot be checked: an unresolved CDK token
 * (what an `ssm:` config reference becomes), a CloudFormation dynamic reference (`{{resolve:...}}`,
 * which some config reference forms produce), or CDK's placeholder for an SSM lookup
 * (`@mdaaLookupSSMValues`) whose value is not in context yet. Rejecting the placeholder would fail the
 * first synth pass and so stop the lookup from ever running.
 */
export function isUnresolvedAtSynth(value: string): boolean {
  return Token.isUnresolved(value) || value.includes('{{resolve:') || value.startsWith(SSM_LOOKUP_PLACEHOLDER_PREFIX);
}
