/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { IMdaaResourceNaming } from '@aws-mdaa/naming';
import { MdaaResourceTypeAwareTestNaming } from './resource-type-aware-naming';
import { MdaaTestApp } from './test-app';

/**
 * A module name long enough that `test-org-test-env-test-domain-<module>-<suffix>` reaches the
 * 64-character cap `MdaaLambdaFunction` applies to function names, for any suffix. Use it with
 * `assertLambdaLogGrantsMatchFunctions` so a grant that skips the cap's truncation stops matching.
 */
export const CAP_EXCEEDING_TEST_MODULE_NAME = 'module-name-long-enough-to-truncate-lambda-names';

/**
 * The namings to synthesize a construct under when checking its log-write grants, as
 * `[label, namingFor]` pairs for `describe.each`: the default naming, and one whose names depend on
 * the resource type, which catches a grant and a function that disagree on the type.
 */
export const LAMBDA_LOG_GRANT_TEST_NAMINGS: ReadonlyArray<[string, (testApp: MdaaTestApp) => IMdaaResourceNaming]> = [
  ['default naming', testApp => testApp.naming],
  ['resource-type-aware naming', testApp => new MdaaResourceTypeAwareTestNaming(testApp.naming)],
];

/** A log-write grant on a `/aws/lambda/` log group that no Lambda in the same template is named for. */
export interface UnmatchedLambdaLogGrant {
  /**
   * Logical ID of the resource holding the grant: an `AWS::IAM::Policy` or `AWS::IAM::ManagedPolicy`,
   * or an `AWS::IAM::Role` for a grant in its inline `Policies`.
   */
  readonly policyLogicalId: string;
  /** The `<name>` in the granted `/aws/lambda/<name>` log group. */
  readonly grantedName: string;
  /**
   * True for a grant on exactly `/aws/lambda/<name>` (`.../aws/lambda/<name>:*`), false for a grant
   * on every log group whose name starts with it (`.../aws/lambda/<name>*`).
   */
  readonly exact: boolean;
}

/** Options for `findUnmatchedLambdaLogGrants` and `assertLambdaLogGrantsMatchFunctions`. */
export interface LambdaLogGrantCheckOptions {
  /**
   * Regex patterns tested against each grant's `grantedName`. Matching grants are not checked. Use
   * this for a grant on a Lambda defined outside the template, such as in another stack, or on one
   * without a literal `FunctionName`.
   */
  readonly ignoreGrantPatterns?: string[];
}

type PolicySource = { readonly logicalId: string; readonly document: unknown };

/**
 * Stands in for the non-literal parts of an `Fn::Join` ARN. Braces can't appear in a Lambda
 * function or log group name, and the grant pattern excludes them, so a name built from an
 * unresolved token never matches, wherever the token sits in the ARN.
 */
const TOKEN_PLACEHOLDER = '{token}';

/**
 * Matches a log-group ARN granting `/aws/lambda/<literal name>*` (a prefix) or
 * `/aws/lambda/<literal name>:*` (exactly that log group). Other shapes, such as a wildcard inside
 * the name or a grant on a single log stream, are not checked.
 */
const LAMBDA_LOG_GRANT = /:log-group:\/aws\/lambda\/([^*:{}]+)(:?)\*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Renders a policy `Resource` entry as a string, with every non-literal part of an `Fn::Join`
 * replaced by `TOKEN_PLACEHOLDER`. Returns undefined for any other intrinsic.
 */
function renderResource(resource: unknown): string | undefined {
  if (typeof resource === 'string') {
    return resource;
  }
  const join = isRecord(resource) ? resource['Fn::Join'] : undefined;
  if (!Array.isArray(join) || typeof join[0] !== 'string' || !Array.isArray(join[1])) {
    return undefined;
  }
  return join[1].map(part => (typeof part === 'string' ? part : TOKEN_PLACEHOLDER)).join(join[0]);
}

/** Every policy document in the template, with the logical ID of the resource that holds it. */
function policySources(resources: [string, unknown][]): PolicySource[] {
  return resources.flatMap(([logicalId, resource]) => {
    if (!isRecord(resource) || !isRecord(resource.Properties)) return [];
    const properties = resource.Properties;
    if (resource.Type === 'AWS::IAM::Policy' || resource.Type === 'AWS::IAM::ManagedPolicy') {
      return [{ logicalId, document: properties.PolicyDocument }];
    }
    if (resource.Type === 'AWS::IAM::Role') {
      return asArray(properties.Policies)
        .filter(isRecord)
        .map(inlinePolicy => ({ logicalId, document: inlinePolicy.PolicyDocument }));
    }
    return [];
  });
}

function lambdaLogGrants(source: PolicySource): UnmatchedLambdaLogGrant[] {
  const statements = isRecord(source.document) ? asArray(source.document.Statement) : [];
  return statements
    .filter(isRecord)
    .filter(statement => statement.Effect !== 'Deny')
    .flatMap(statement => asArray(statement.Resource))
    .map(renderResource)
    .flatMap(arn => {
      const match = arn === undefined ? null : LAMBDA_LOG_GRANT.exec(arn);
      return match ? [{ policyLogicalId: source.logicalId, grantedName: match[1], exact: match[2] === ':' }] : [];
    });
}

function literalFunctionNames(resources: [string, unknown][]): string[] {
  return resources.flatMap(([, resource]) => {
    if (!isRecord(resource) || resource.Type !== 'AWS::Lambda::Function' || !isRecord(resource.Properties)) {
      return [];
    }
    const name = resource.Properties.FunctionName;
    return typeof name === 'string' ? [name] : [];
  });
}

/**
 * Finds IAM grants on `/aws/lambda/` log groups that no `AWS::Lambda::Function` in the same
 * template is named for. Such a grant never matches the function's log group, so the function
 * silently has no permission to write its logs.
 *
 * Grants are read from `AWS::IAM::Policy` and `AWS::IAM::ManagedPolicy` documents and from the
 * inline `Policies` of `AWS::IAM::Role`, in the two shapes described on `UnmatchedLambdaLogGrant`.
 * A grant whose name is built from an unresolved token is skipped, since synth can't tell what it
 * covers. A grant can only match a function whose `FunctionName` is a literal string, so a grant on
 * a function without one, or on a function in another template, is reported; exclude those with
 * `options.ignoreGrantPatterns`.
 * @param template A synthesized CloudFormation template, e.g. `Template.fromStack(stack).toJSON()`.
 * @param options Grants to leave unchecked.
 */
export function findUnmatchedLambdaLogGrants(
  template: Record<string, unknown>,
  options?: LambdaLogGrantCheckOptions,
): UnmatchedLambdaLogGrant[] {
  const resources = Object.entries(isRecord(template.Resources) ? template.Resources : {});
  const functionNames = literalFunctionNames(resources);
  const ignored = (options?.ignoreGrantPatterns ?? []).map(pattern => new RegExp(pattern));
  const covers = (grant: UnmatchedLambdaLogGrant, name: string) =>
    grant.exact ? name === grant.grantedName : name.startsWith(grant.grantedName);

  const unmatched = policySources(resources)
    .flatMap(lambdaLogGrants)
    .filter(grant => !ignored.some(pattern => pattern.test(grant.grantedName)))
    .filter(grant => !functionNames.some(name => covers(grant, name)));
  // A policy usually repeats a grant across statements; report each one once.
  return [
    ...new Map(
      unmatched.map(grant => [`${grant.policyLogicalId}|${grant.grantedName}|${grant.exact}`, grant]),
    ).values(),
  ];
}

/**
 * Throws if any `/aws/lambda/` log-write grant in `template` matches no Lambda function in the same
 * template. See `findUnmatchedLambdaLogGrants`.
 * @param template A synthesized CloudFormation template.
 * @param label Identifies the template in the error message, e.g. a stack name.
 * @param options Grants to leave unchecked.
 */
export function assertLambdaLogGrantsMatchFunctions(
  template: Record<string, unknown>,
  label = 'template',
  options?: LambdaLogGrantCheckOptions,
): void {
  const unmatched = findUnmatchedLambdaLogGrants(template, options);
  if (unmatched.length === 0) {
    return;
  }
  const lines = unmatched.map(
    grant => `  ${grant.policyLogicalId}: /aws/lambda/${grant.grantedName}${grant.exact ? ':*' : '*'}`,
  );
  throw new Error(
    `[${label}] ${unmatched.length} log-write grant(s) match no Lambda FunctionName in the same template, ` +
      `so those functions can't write their logs:\n${lines.join('\n')}\n` +
      'Derive the granted name with MdaaLambdaFunction.resolveFunctionName, the same derivation the function uses.',
  );
}
