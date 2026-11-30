/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, afterEach, jest } from '@jest/globals';
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runBaselineDiff } from '../lib/diff';

const snapshotsDir = path.join(__dirname, '__snapshots__');
const configName = 'lambda-log-grants';
const baselineFile = path.join(snapshotsDir, `${configName}.baseline.json`);

/** Adds a function named `functionName` to `stack`, and a role grant on `/aws/lambda/<grantedName>*`. */
function addFunctionWithLogGrant(stack: cdk.Stack, functionName: string, grantedName: string): void {
  const role = new iam.Role(stack, 'Role', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });
  new lambda.Function(stack, 'Function', {
    functionName,
    runtime: lambda.Runtime.NODEJS_24_X,
    handler: 'index.handler',
    code: lambda.Code.fromInline('exports.handler = async () => {};'),
    role,
  });
  role.addToPolicy(
    new iam.PolicyStatement({
      actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [`arn:aws:logs:*:*:log-group:/aws/lambda/${grantedName}*`],
    }),
  );
}

/** Adds a function to `stack`, and a role grant on the log group of a function the stack doesn't have. */
function addMismatchedGrant(stack: cdk.Stack): void {
  addFunctionWithLogGrant(stack, 'deployed-function', 'granted-function');
}

/** An app whose only stack has a mismatched grant. */
function mismatchedGrantApp(): cdk.App {
  const app = new cdk.App({ context: { module_configs: `${configName}.yaml` } });
  addMismatchedGrant(new cdk.Stack(app, 'TestStack'));
  return app;
}

const expectedError = '[Log Grant: TestStack] 1 log-write grant(s) match no Lambda FunctionName in the same template';

afterEach(() => {
  fs.rmSync(baselineFile, { force: true });
  delete process.env.UPDATE_BASELINES;
});

describe('runBaselineDiff with a log-write grant that matches no Lambda', () => {
  it('fails naming the policy and grant, and writes no baseline on a first run', async () => {
    const result = runBaselineDiff('Log Grant', mismatchedGrantApp);

    await expect(result).rejects.toThrow(expectedError);
    await expect(result).rejects.toThrow(/RoleDefaultPolicy\w+: \/aws\/lambda\/granted-function\*/);
    expect(fs.existsSync(baselineFile)).toBe(false);
  });

  it('fails and leaves an existing baseline untouched with UPDATE_BASELINES=true', async () => {
    const stale = JSON.stringify({ Resources: { Stale: { Type: 'AWS::CloudFormation::WaitConditionHandle' } } });
    fs.mkdirSync(snapshotsDir, { recursive: true });
    fs.writeFileSync(baselineFile, stale);

    // UPDATE_BASELINES is read when the module loads, so load a fresh copy with it set
    process.env.UPDATE_BASELINES = 'true';
    const loaded: { diff?: typeof import('../lib/diff') } = {};
    jest.isolateModules(() => {
      loaded.diff = require('../lib/diff'); // eslint-disable-line @typescript-eslint/no-require-imports
    });
    const isolated = loaded.diff;
    if (!isolated) throw new Error('lib/diff did not load in isolateModules');
    await expect(isolated.runBaselineDiff('Log Grant', mismatchedGrantApp)).rejects.toThrow(expectedError);
    expect(fs.readFileSync(baselineFile, 'utf-8')).toBe(stale);
  });

  it('passes when ignoreLambdaLogGrantPatterns covers the grant', async () => {
    await runBaselineDiff('Log Grant', mismatchedGrantApp, { ignoreLambdaLogGrantPatterns: ['^granted-function$'] });

    expect(fs.existsSync(baselineFile)).toBe(true);
  });
});

describe('runBaselineDiff with several stacks, one with a log-write grant that matches no Lambda', () => {
  const stackBaselines = ['CleanStack', 'TestStack'].map(stack =>
    path.join(snapshotsDir, `${configName}.${stack}.baseline.json`),
  );

  afterEach(() => {
    stackBaselines.forEach(file => fs.rmSync(file, { force: true }));
  });

  it('fails naming only the stack with the mismatched grant, and writes no baseline', async () => {
    const result = runBaselineDiff('Log Grant', () => {
      const app = new cdk.App({ context: { module_configs: `${configName}.yaml` } });
      addFunctionWithLogGrant(new cdk.Stack(app, 'CleanStack'), 'clean-function', 'clean-function');
      addMismatchedGrant(new cdk.Stack(app, 'TestStack'));
      return app;
    });

    await expect(result).rejects.toThrow(expectedError);
    await expect(result).rejects.not.toThrow('CleanStack');
    stackBaselines.forEach(file => expect(fs.existsSync(file)).toBe(false));
  });
});
