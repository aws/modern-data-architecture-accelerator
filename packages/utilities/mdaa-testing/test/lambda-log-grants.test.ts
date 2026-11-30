/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaResourceType } from '@aws-mdaa/naming';
import {
  assertLambdaLogGrantsMatchFunctions,
  CAP_EXCEEDING_TEST_MODULE_NAME,
  findUnmatchedLambdaLogGrants,
  LAMBDA_LOG_GRANT_TEST_NAMINGS,
  MdaaResourceTypeAwareTestNaming,
  MdaaTestApp,
} from '../lib';

const LOG_GROUP_ARN_PREFIX = 'arn:test-partition:logs:*:*:log-group:/aws/lambda/';

function lambdaFunction(functionName: unknown) {
  return { Type: 'AWS::Lambda::Function', Properties: { FunctionName: functionName } };
}

function policy(resource: unknown, type = 'AWS::IAM::Policy', effect = 'Allow') {
  return {
    Type: type,
    Properties: {
      PolicyDocument: { Statement: [{ Effect: effect, Action: 'logs:PutLogEvents', Resource: resource }] },
    },
  };
}

describe('findUnmatchedLambdaLogGrants', () => {
  test('accepts a grant whose name is a prefix of a function name', () => {
    const template = {
      Resources: {
        Fn: lambdaFunction('org-env-domain-module-handler'),
        Policy: policy([`${LOG_GROUP_ARN_PREFIX}org-env-domain-module-handler*`]),
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([]);
  });

  test('reports a grant on an untruncated name once the function name is truncated', () => {
    const template = {
      Resources: {
        Fn: lambdaFunction('org-env-domain-module-hand-1a2b3c4d'),
        Policy: policy(`${LOG_GROUP_ARN_PREFIX}org-env-domain-module-handler*`),
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([
      { policyLogicalId: 'Policy', grantedName: 'org-env-domain-module-handler', exact: false },
    ]);
  });

  test('reports grants in managed policies and in Fn::Join ARNs, once per policy', () => {
    const joinedArn = {
      'Fn::Join': [
        '',
        ['arn:', { Ref: 'AWS::Partition' }, ':logs:test-region:test-account:log-group:/aws/lambda/missing*'],
      ],
    };
    const template = {
      Resources: {
        Fn: lambdaFunction('present'),
        Managed: policy([joinedArn, joinedArn], 'AWS::IAM::ManagedPolicy'),
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([
      { policyLogicalId: 'Managed', grantedName: 'missing', exact: false },
    ]);
  });

  test('skips grant names it cannot resolve at synth time, and shapes it does not check', () => {
    const tokenInName = { 'Fn::Join': ['', [`${LOG_GROUP_ARN_PREFIX}prefix-`, { Ref: 'Name' }, '*']] };
    const tokenAtEnd = { 'Fn::Join': ['', [`${LOG_GROUP_ARN_PREFIX}prefix-`, { Ref: 'Name' }]] };
    const template = {
      Resources: {
        Token: policy([tokenInName, tokenAtEnd, { 'Fn::GetAtt': ['Fn', 'Arn'] }]),
        Wildcard: policy(`${LOG_GROUP_ARN_PREFIX}*CustomCDK*`),
        LogStream: policy(`${LOG_GROUP_ARN_PREFIX}missing:log-stream:*`),
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([]);
  });

  test('checks an exact-name grant against whole function names', () => {
    const template = {
      Resources: {
        Fn: lambdaFunction('handler-function'),
        Matching: policy(`${LOG_GROUP_ARN_PREFIX}handler-function:*`),
        PrefixOnly: policy(`${LOG_GROUP_ARN_PREFIX}handler:*`),
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([
      { policyLogicalId: 'PrefixOnly', grantedName: 'handler', exact: true },
    ]);
  });

  test('checks grants in the inline policies of a role', () => {
    const template = {
      Resources: {
        Role: {
          Type: 'AWS::IAM::Role',
          Properties: {
            Policies: [
              {
                PolicyName: 'logs',
                PolicyDocument: { Statement: [{ Effect: 'Allow', Resource: `${LOG_GROUP_ARN_PREFIX}missing*` }] },
              },
            ],
          },
        },
        RoleWithoutPolicies: { Type: 'AWS::IAM::Role', Properties: {} },
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([
      { policyLogicalId: 'Role', grantedName: 'missing', exact: false },
    ]);
  });

  test('reports a grant on a function without a literal FunctionName, unless it is ignored', () => {
    const template = {
      Resources: {
        Unnamed: { Type: 'AWS::Lambda::Function', Properties: {} },
        TokenNamed: lambdaFunction({ Ref: 'Name' }),
        Policy: policy([`${LOG_GROUP_ARN_PREFIX}unnamed*`, `${LOG_GROUP_ARN_PREFIX}other-stack-function*`]),
      },
    };
    expect(findUnmatchedLambdaLogGrants(template).map(grant => grant.grantedName)).toEqual([
      'unnamed',
      'other-stack-function',
    ]);
    expect(findUnmatchedLambdaLogGrants(template, { ignoreGrantPatterns: ['^unnamed$', '^other-stack-'] })).toEqual([]);
  });

  test('ignores Deny statements, non-policy resources and templates without resources', () => {
    const template = {
      Resources: {
        Deny: policy(`${LOG_GROUP_ARN_PREFIX}missing*`, 'AWS::IAM::Policy', 'Deny'),
        Bucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: `${LOG_GROUP_ARN_PREFIX}missing*` } },
        NoDocument: { Type: 'AWS::IAM::Policy', Properties: {} },
      },
    };
    expect(findUnmatchedLambdaLogGrants(template)).toEqual([]);
    expect(findUnmatchedLambdaLogGrants({})).toEqual([]);
  });
});

describe('assertLambdaLogGrantsMatchFunctions', () => {
  test('passes when every grant matches a function', () => {
    const template = { Resources: { Fn: lambdaFunction('fn'), Policy: policy(`${LOG_GROUP_ARN_PREFIX}fn*`) } };
    expect(() => assertLambdaLogGrantsMatchFunctions(template)).not.toThrow();
  });

  test('names the template, policy and grant when a grant matches no function', () => {
    const template = {
      Resources: {
        Policy: policy(`${LOG_GROUP_ARN_PREFIX}missing*`),
        Exact: policy(`${LOG_GROUP_ARN_PREFIX}exact-missing:*`),
      },
    };
    expect(() => assertLambdaLogGrantsMatchFunctions(template, 'my-stack')).toThrow(
      /\[my-stack\] 2 log-write grant\(s\)[\s\S]*Policy: \/aws\/lambda\/missing\*\n {2}Exact: \/aws\/lambda\/exact-missing:\*/,
    );
  });

  test('passes when the unmatched grants are ignored', () => {
    const template = { Resources: { Policy: policy(`${LOG_GROUP_ARN_PREFIX}missing*`) } };
    expect(() =>
      assertLambdaLogGrantsMatchFunctions(template, 'my-stack', { ignoreGrantPatterns: ['^missing$'] }),
    ).not.toThrow();
  });
});

describe('CAP_EXCEEDING_TEST_MODULE_NAME', () => {
  test('pushes every MdaaTestApp resource name past the 64-character Lambda name cap', () => {
    const testApp = new MdaaTestApp({ moduleName: CAP_EXCEEDING_TEST_MODULE_NAME });
    expect(testApp.naming.resourceName(undefined).length).toBeGreaterThanOrEqual(64);
  });
});

describe('LAMBDA_LOG_GRANT_TEST_NAMINGS', () => {
  test('pairs the default naming with one whose names depend on the resource type', () => {
    const testApp = new MdaaTestApp();
    expect(LAMBDA_LOG_GRANT_TEST_NAMINGS.map(([label]) => label)).toEqual([
      'default naming',
      'resource-type-aware naming',
    ]);
    const [[, defaultNamingFor], [, typeAwareNamingFor]] = LAMBDA_LOG_GRANT_TEST_NAMINGS;

    expect(defaultNamingFor(testApp)).toBe(testApp.naming);

    const typeAware = typeAwareNamingFor(testApp);
    expect(typeAware).toBeInstanceOf(MdaaResourceTypeAwareTestNaming);
    expect(typeAware.withResourceType(MdaaResourceType.LAMBDA_FUNCTION).resourceName('fn')).not.toBe(
      typeAware.withResourceType(MdaaResourceType.CUSTOM_RESOURCE).resourceName('fn'),
    );
  });
});
