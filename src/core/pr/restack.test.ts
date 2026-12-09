import { describe, expect, test } from 'vitest';

import { describeRebase } from './restack.ts';

describe('describeRebase', () => {
  test('prints each problem before a changed verdict', () => {
    const text = describeRebase({
      commits: [
        { kind: 'dropped', oldCommit: 'c'.repeat(40) },
        { kind: 'added', newCommit: 'a'.repeat(40) },
      ],
      problems: [
        'the new range holds the merge commit '.concat('b'.repeat(40)),
        'the old range holds the merge commit '.concat('d'.repeat(40)),
      ],
      isBaseOnly: false,
    });

    expect(text).toBe(
      [
        `Commit: dropped ${'c'.repeat(40)}`,
        `Commit: added ${'a'.repeat(40)}`,
        `Problem: the new range holds the merge commit ${'b'.repeat(40)}`,
        `Problem: the old range holds the merge commit ${'d'.repeat(40)}`,
        'Rebase: changed',
        '',
      ].join('\n'),
    );
  });
});
