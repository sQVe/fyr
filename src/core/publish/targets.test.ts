import { describe, expect, test } from 'vitest';

import { describeProblems } from './targets.ts';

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
