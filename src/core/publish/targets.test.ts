import { describe, expect, test } from 'vitest';

import { checkHeadTarget, describeProblems } from './targets.ts';

describe('describeProblems', () => {
  test('prints one line per problem, with its kind first', () => {
    const text = describeProblems([
      { kind: 'drift', text: 'the pull request is merged' },
      { kind: 'refused', text: 'the run 7 is at attempt 2 and can only be rerun once' },
    ]);

    expect(text).toBe(
      'Drift: the pull request is merged\nRefused: the run 7 is at attempt 2 and can only be rerun once\n',
    );
  });
});

describe('checkHeadTarget', () => {
  test('reports a missing head as drift when no push is planned', () => {
    expect(checkHeadTarget('abc', undefined, undefined, 'the read')).toEqual({
      kind: 'drift',
      text: 'the head is undefined, and the read has abc',
    });
  });
});
