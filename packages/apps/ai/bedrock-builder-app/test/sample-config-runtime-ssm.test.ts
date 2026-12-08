/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaTestApp } from '@aws-mdaa/testing';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from 'yaml';

const SAMPLE_DIR = path.join(__dirname, '..', 'sample_configs');

// `ssm:/<org>/<domain>/<runtime module>/<resource type>/<runtime name>/id`
const RUNTIME_ID_REF = /^ssm:\/(\{\{org\}\})\/(\{\{domain\}\})\/([^/]+)\/([^/]+)\/([^/]+)\/id$/;

type RuntimeIdRef = [file: string, evaluation: string, id: string];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ssmRuntimeIds(file: string): RuntimeIdRef[] {
  const config: unknown = parse(fs.readFileSync(path.join(SAMPLE_DIR, file), 'utf8'));
  const evaluations = isRecord(config) && isRecord(config.onlineEvaluations) ? config.onlineEvaluations : {};
  return Object.entries(evaluations).flatMap(([name, evaluation]): RuntimeIdRef[] => {
    const agent = isRecord(evaluation) ? evaluation.agent : undefined;
    const runtime = isRecord(agent) ? agent.runtime : undefined;
    const id = isRecord(runtime) ? runtime.id : undefined;
    return typeof id === 'string' && id.startsWith('ssm:') ? [[file, name, id]] : [];
  });
}

// The Runtime module publishes a runtime's id through MdaaParamAndOutput as resource type
// `agentRuntime`, the runtime's config name and `id` (storeSSMParameters in
// bedrock-agentcore-runtime-l3-construct), under naming.ssmPath, which lowercases the path. SSM
// parameter names are case-sensitive, so a sample that spells the path any other way fails at
// deploy, when the evaluation's SSM parameter cannot be resolved.
describe('sample configs spell a runtime id ssm: path as the naming publishes it', () => {
  const refs = fs
    .readdirSync(SAMPLE_DIR)
    .filter(file => file.endsWith('.yaml'))
    .sort()
    .flatMap(ssmRuntimeIds);

  test('at least one sample references a runtime by an ssm: id', () => {
    expect(refs.length).toBeGreaterThan(0);
  });

  test.each(refs)('%s: %s', (_, __, id) => {
    const match = RUNTIME_ID_REF.exec(id);
    expect(match).not.toBeNull();
    const [, org, domain, moduleName, , runtimeName] = match ?? [];
    const naming = new MdaaTestApp().naming.withOrg(org).withDomain(domain).withModuleName(moduleName);
    expect(id).toBe(`ssm:${naming.ssmPath(`agentRuntime/${runtimeName}/id`)}`);
  });
});
