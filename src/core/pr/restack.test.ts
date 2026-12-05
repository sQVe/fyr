import { describe, expect, test } from 'vitest';

import { makeRebase, twoLines } from '../../../tests/rebaseRepository.ts';
import { compareRebase, describeRebase } from './restack.ts';

describe('compareRebase', () => {
  test('finds a rebase that only moved the base', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const newHead = repository.head();

    const comparison = compareRebase({ oldBase, oldHead, newBase, newHead }, repository.runGit);

    expect(comparison.isBaseOnly).toBe(true);
    expect(comparison.commits.map((match) => match.kind)).toEqual(['same', 'same']);
    expect(comparison.problems).toEqual([]);
  });

  test('rejects a rebase that changed the patch of a commit', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();

    repository.runGit(['reset', '--quiet', '--hard', 'HEAD~1']);

    const newHead = repository.commit(
      'two.txt',
      ['edited\n', ...twoLines.slice(1)].join(''),
      'add two',
    );

    const comparison = compareRebase({ oldBase, oldHead, newBase, newHead }, repository.runGit);

    expect(comparison.isBaseOnly).toBe(false);
    expect(comparison.commits.map((match) => match.kind)).toEqual(['same', 'changed']);
  });

  test('rejects a new range that holds a merge commit, which range-diff leaves out', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const rebasedHead = repository.head();

    const merge = repository
      .runGit([
        'commit-tree',
        `${rebasedHead}^{tree}`,
        '-p',
        rebasedHead,
        '-p',
        newBase,
        '-m',
        'merge',
      ])
      .trim();

    const comparison = compareRebase(
      { oldBase, oldHead, newBase, newHead: merge },
      repository.runGit,
    );

    expect(comparison.commits.map((match) => match.kind)).toEqual(['same', 'same']);
    expect(comparison.problems).toEqual([`the new range holds the merge commit ${merge}`]);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects a new head that does not sit on the new base', () => {
    const { repository, oldBase, oldHead } = makeRebase();
    const newHead = repository.head();

    repository.runGit(['switch', '--quiet', 'main']);
    const laterBase = repository.commit('later.txt', 'later\n', 'move main again');

    const comparison = compareRebase(
      { oldBase, oldHead, newBase: laterBase, newHead },
      repository.runGit,
    );

    expect(comparison.commits.map((match) => match.kind)).toEqual(['same', 'same']);

    expect(comparison.problems).toEqual([
      `the new base ${laterBase} is not an ancestor of the new head ${newHead}`,
    ]);

    expect(comparison.isBaseOnly).toBe(false);
  });

  test('names a dropped and an added commit', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const dropped = repository.runGit(['rev-parse', `${oldHead}~1`]).trim();

    repository.runGit(['switch', '--quiet', '--create', 'reshaped', newBase]);
    repository.runGit(['cherry-pick', oldHead]);
    const added = repository.commit('three.txt', 'three\n', 'add three');

    const comparison = compareRebase(
      { oldBase, oldHead, newBase, newHead: added },
      repository.runGit,
    );

    expect(comparison.commits).toContainEqual({ kind: 'dropped', oldCommit: dropped });
    expect(comparison.commits).toContainEqual({ kind: 'added', newCommit: added });
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects an old range that holds a merge commit', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const newHead = repository.head();

    const oldMerge = repository
      .runGit(['commit-tree', `${oldHead}^{tree}`, '-p', oldHead, '-p', oldBase, '-m', 'merge'])
      .trim();

    const comparison = compareRebase(
      { oldBase, oldHead: oldMerge, newBase, newHead },
      repository.runGit,
    );

    expect(comparison.problems).toEqual([`the old range holds the merge commit ${oldMerge}`]);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects an old head that does not sit on the old base', () => {
    const { repository, oldHead, newBase } = makeRebase();
    const newHead = repository.head();

    const comparison = compareRebase(
      { oldBase: newBase, oldHead, newBase, newHead },
      repository.runGit,
    );

    expect(comparison.problems).toContain(
      `the old base ${newBase} is not an ancestor of the old head ${oldHead}`,
    );

    expect(comparison.isBaseOnly).toBe(false);
  });
});

describe('describeRebase', () => {
  test('prints one line per commit and the verdict last', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const newHead = repository.head();
    const oldCommits = repository.runGit(['rev-list', '--reverse', `${oldBase}..${oldHead}`]);
    const newCommits = repository.runGit(['rev-list', '--reverse', `${newBase}..${newHead}`]);
    const [oldFirst, oldSecond] = oldCommits.trim().split('\n');
    const [newFirst, newSecond] = newCommits.trim().split('\n');

    const text = describeRebase(
      compareRebase({ oldBase, oldHead, newBase, newHead }, repository.runGit),
    );

    expect(text).toBe(
      [
        `Commit: same ${String(oldFirst)} ${String(newFirst)}`,
        `Commit: same ${String(oldSecond)} ${String(newSecond)}`,
        'Rebase: base-only',
        '',
      ].join('\n'),
    );
  });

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
