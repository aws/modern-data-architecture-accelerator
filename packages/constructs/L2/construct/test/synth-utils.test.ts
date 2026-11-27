/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { Token } from 'aws-cdk-lib';
import { isUnresolvedAtSynth } from '../lib';

describe('isUnresolvedAtSynth', () => {
  test('isUnresolvedAtSynth recognizes tokens, dynamic references and the SSM lookup placeholder', () => {
    expect(isUnresolvedAtSynth(Token.asString({ Ref: 'KnowledgeBaseId' }))).toBe(true);
    expect(isUnresolvedAtSynth('{{resolve:ssm:/kb/id}}')).toBe(true);
    expect(isUnresolvedAtSynth('dummy-value-for-/shared-kb/knowledgebase/kb-runbooks/id')).toBe(true);
    expect(isUnresolvedAtSynth('ABCDE12345')).toBe(false);
  });
});
