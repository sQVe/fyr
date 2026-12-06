import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { makeRebase, twoLines } from '../../../tests/rebaseRepository.ts';
import { CommandFailureError } from '../process.ts';
import { compareRebase, describeRebase } from './restack.ts';

type Repository = ReturnType<typeof makeRebase>['repository'];

// Builds one branch on the old base and one on the new base, each with its own commits, and
// compares them as the branch before and after a rebase.
const compareSides = (
  writeOld: (repository: Repository) => void,
  writeNew: (repository: Repository) => void,
) => {
  const { repository, oldBase, newBase } = makeRebase();

  repository.runGit(['switch', '--quiet', '--create', 'old-side', oldBase]);
  writeOld(repository);
  const oldHead = repository.head();

  repository.runGit(['switch', '--quiet', '--create', 'new-side', newBase]);
  writeNew(repository);
  const newHead = repository.head();

  return compareRebase({ oldBase, oldHead, newBase, newHead }, repository.runGit);
};

const commitExecutable = (repository: Repository, file: string, text: string) => {
  writeFileSync(join(repository.folder, file), text);
  repository.runGit(['add', file]);
  repository.runGit(['update-index', '--chmod=+x', file]);
  repository.runGit(['commit', '--quiet', '-m', `add ${file}`]);
};

const commitWithoutMessage = (repository: Repository, file: string, text: string) => {
  writeFileSync(join(repository.folder, file), text);
  repository.runGit(['add', file]);
  repository.runGit(['commit', '--quiet', '--allow-empty-message', '-m', '']);
};

const block = ['sec\n', 'a\n', 'b\n', 'c\n', 'TARGET\n', 'd\n', 'e\n', 'f\n', 'g\n'];

const twoBlocks = (first: string, second: string) => {
  const lines = [...block, ...block].map((line, index) => {
    if (line !== 'TARGET\n') {
      return line;
    }

    return index < block.length ? first : second;
  });

  return lines.join('');
};

const addBlocks = (repository: Repository) =>
  repository.commit('f', twoBlocks('TARGET\n', 'TARGET\n'), 'add blocks');

const commitEmpty = (repository: Repository, extraArguments: string[]) => {
  repository.runGit(['commit', '--quiet', '--allow-empty', '-m', 'empty', ...extraArguments]);
};

// `git commit` turns a message that is not UTF-8 into UTF-8, so this writes the commit object
// itself, with the message bytes unchanged.
const commitMessageBytes = (repository: Repository, message: Uint8Array) => {
  const tree = repository.runGit(['rev-parse', 'HEAD^{tree}']).trim();
  const parent = repository.head();
  const person = 'Fyr Test <fyr@example.invalid> 1700000000 +0000';
  const header = `tree ${tree}\nparent ${parent}\nauthor ${person}\ncommitter ${person}\n\n`;
  const objectFile = join(repository.folder, 'commit.bin');

  writeFileSync(objectFile, Buffer.concat([Buffer.from(header), message]));
  const commit = repository.runGit(['hash-object', '-t', 'commit', '-w', objectFile]).trim();

  repository.runGit(['reset', '--quiet', '--hard', commit]);
};

const kinds = (comparison: ReturnType<typeof compareRebase>) =>
  comparison.commits.map((match) => match.kind);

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

  test('rejects a new range that holds a merge commit', () => {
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

  test('names an added commit past the end of the old range', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const added = repository.commit('three.txt', 'three\n', 'add three');

    const comparison = compareRebase(
      { oldBase, oldHead, newBase, newHead: added },
      repository.runGit,
    );

    expect(comparison.commits.map((match) => match.kind)).toEqual(['same', 'same', 'added']);
    expect(comparison.commits.at(-1)).toEqual({ kind: 'added', newCommit: added });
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

describe('compareRebase on changes a text patch hides', () => {
  test('rejects a binary file whose contents changed', () => {
    const comparison = compareSides(
      (repository) => repository.commit('bin.dat', '\u0000\u0001AAAA', 'add bin'),
      (repository) => repository.commit('bin.dat', '\u0000\u0001BBBB', 'add bin'),
    );

    expect(kinds(comparison)).toEqual(['changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects a file that became executable', () => {
    const comparison = compareSides(
      (repository) => repository.commit('a', 'a\n', 'add a'),
      (repository) => {
        commitExecutable(repository, 'a', 'a\n');
      },
    );

    expect(kinds(comparison)).toEqual(['changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects an edit that moved to an identical block', () => {
    const comparison = compareSides(
      (repository) => {
        addBlocks(repository);
        repository.commit('f', twoBlocks('EDITED\n', 'TARGET\n'), 'edit');
      },
      (repository) => {
        addBlocks(repository);
        repository.commit('f', twoBlocks('TARGET\n', 'EDITED\n'), 'edit');
      },
    );

    expect(kinds(comparison)).toEqual(['same', 'changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects commits that changed their order', () => {
    const comparison = compareSides(
      (repository) => {
        repository.commit('a', 'a\n', 'add a');
        repository.commit('b', 'b\n', 'add b');
      },
      (repository) => {
        repository.commit('b', 'b\n', 'add b');
        repository.commit('a', 'a\n', 'add a');
      },
    );

    expect(kinds(comparison)).toEqual(['changed', 'changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects a changed commit that has no message', () => {
    const comparison = compareSides(
      (repository) => {
        commitWithoutMessage(repository, 'a', 'a\n');
      },
      (repository) => {
        commitWithoutMessage(repository, 'a', 'DIFFERENT\n');
      },
    );

    expect(kinds(comparison)).toEqual(['changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects a commit whose replay conflicts, even when the rebase resolved it', () => {
    const comparison = compareSides(
      (repository) => repository.commit('main.txt', 'mine\n', 'add main'),
      (repository) => repository.commit('main.txt', 'mine\n', 'add main'),
    );

    expect(kinds(comparison)).toEqual(['changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects a commit whose message alone changed', () => {
    const comparison = compareSides(
      (repository) => repository.commit('a', 'a\n', 'add a'),
      (repository) => repository.commit('a', 'a\n', 'add the a file'),
    );

    expect(kinds(comparison)).toEqual(['changed']);
    expect(comparison.isBaseOnly).toBe(false);
  });

  test('rejects a commit whose author name changed', () => {
    const comparison = compareSides(
      (repository) => {
        commitEmpty(repository, []);
      },
      (repository) => {
        commitEmpty(repository, ['--author=Someone Else <fyr@example.invalid>']);
      },
    );

    expect(kinds(comparison)).toEqual(['changed']);
  });

  test('rejects a commit whose author email changed', () => {
    const comparison = compareSides(
      (repository) => {
        commitEmpty(repository, []);
      },
      (repository) => {
        commitEmpty(repository, ['--author=Fyr Test <other@example.invalid>']);
      },
    );

    expect(kinds(comparison)).toEqual(['changed']);
  });

  test('rejects commits that differ only in author date and changed their order', () => {
    const early = ['--date=2020-01-01T00:00:00Z'];
    const late = ['--date=2021-01-01T00:00:00Z'];

    const comparison = compareSides(
      (repository) => {
        commitEmpty(repository, early);
        commitEmpty(repository, late);
      },
      (repository) => {
        commitEmpty(repository, late);
        commitEmpty(repository, early);
      },
    );

    expect(kinds(comparison)).toEqual(['changed', 'changed']);
  });

  test('keeps an unchanged message the same under a Latin-1 log encoding', () => {
    const comparison = compareSides(
      (repository) => {
        repository.runGit(['config', 'i18n.logOutputEncoding', 'ISO-8859-1']);
        repository.commit('a', 'a\n', 'caf\u00E9');
      },
      (repository) => repository.commit('a', 'a\n', 'caf\u00E9'),
    );

    expect(kinds(comparison)).toEqual(['same']);
  });

  test('rejects a message that does not decode as UTF-8', () => {
    const comparison = compareSides(
      (repository) => {
        commitMessageBytes(repository, Uint8Array.of(0x63, 0x61, 0x66, 0xe9));
      },
      (repository) => {
        commitMessageBytes(repository, Uint8Array.of(0x63, 0x61, 0x66, 0xe8));
      },
    );

    expect(kinds(comparison)).toEqual(['changed']);
  });

  test('reads the commits a push sends, not their replacements', () => {
    const comparison = compareSides(
      (repository) => repository.commit('a', 'a\n', 'add a'),
      (repository) => {
        const good = repository.commit('a', 'a\n', 'add a');

        repository.runGit(['reset', '--quiet', '--hard', 'HEAD~1']);
        const bad = repository.commit('a', 'EVIL\n', 'add a');

        repository.runGit(['replace', bad, good]);
      },
    );

    expect(kinds(comparison)).toEqual(['changed']);
  });

  test('counts a conflict that also prints a warning as a change', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const newHead = repository.head();

    const comparison = compareRebase({ oldBase, oldHead, newBase, newHead }, (gitArguments) => {
      if (gitArguments.includes('merge-tree')) {
        throw new CommandFailureError('warning: inexact rename detection was skipped', 1);
      }

      return repository.runGit(gitArguments);
    });

    expect(kinds(comparison)).toEqual(['changed', 'changed']);
  });

  test('stops on a merge-tree failure that is no conflict', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const newHead = repository.head();

    const compare = () =>
      compareRebase({ oldBase, oldHead, newBase, newHead }, (gitArguments) => {
        if (gitArguments.includes('merge-tree')) {
          throw new CommandFailureError('fatal: unable to read blob object', 128);
        }

        return repository.runGit(gitArguments);
      });

    expect(compare).toThrow('fatal: unable to read blob object');
  });

  test('names every commit as dropped when the new range is empty', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();

    const [first = '', second = ''] = repository
      .runGit(['rev-list', '--reverse', `${oldBase}..${oldHead}`])
      .trim()
      .split('\n');

    const comparison = compareRebase(
      { oldBase, oldHead, newBase, newHead: newBase },
      repository.runGit,
    );

    expect(comparison.commits).toEqual([
      { kind: 'dropped', oldCommit: first },
      { kind: 'dropped', oldCommit: second },
    ]);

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
