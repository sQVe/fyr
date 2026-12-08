import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { makeRebase } from '../../../../tests/rebaseRepository.ts';
import { runGitProcess } from '../../git.ts';
import type { RunGit } from '../../git.ts';
import {
  findLockFolder,
  isAncestor,
  listCommits,
  listTouchedPaths,
  readRemoteHead,
  resolveCommit,
} from './git.ts';

describe('findLockFolder', () => {
  test('names a folder in the git folder that all worktrees share', () => {
    const { repository } = makeRebase();

    repository.runGit(['worktree', 'add', '--quiet', '--detach', 'other']);

    const fromWorktree = findLockFolder((gitArguments) =>
      repository.runGit(['-C', 'other', ...gitArguments]),
    );

    expect(fromWorktree).toBe(join(repository.folder, '.git/fyr/pr-feedback'));
  });

  test('drops only the line feed that ends the answer of git', () => {
    const folder = findLockFolder(() => '/tmp/odd\nname/.git\n');

    expect(folder).toBe('/tmp/odd\nname/.git/fyr/pr-feedback');
  });
});

describe('resolveCommit', () => {
  test('gives the full SHA of a commit that a short SHA names', () => {
    const { repository, oldHead } = makeRebase();

    expect(resolveCommit(oldHead.slice(0, 7), repository.runGit)).toBe(oldHead);
  });

  test('gives nothing for a SHA that names no object', () => {
    const { repository } = makeRebase();

    expect(resolveCommit('1'.repeat(40), repository.runGit)).toBeUndefined();
  });

  test('gives nothing for a SHA that names a tree', () => {
    const { repository } = makeRebase();
    const tree = repository.runGit(['rev-parse', 'HEAD^{tree}']).trim();

    expect(resolveCommit(tree, repository.runGit)).toBeUndefined();
  });

  test('reads the commit itself, not the one that replaces it', () => {
    const { repository, oldBase, oldHead } = makeRebase();

    repository.runGit(['replace', oldHead, oldBase]);

    expect(resolveCommit(oldHead, repository.runGit)).toBe(oldHead);
  });

  test('passes on a failure of git that is no answer', () => {
    const { repository, oldHead } = makeRebase();

    const read = () =>
      resolveCommit(oldHead, (gitArguments) =>
        repository.runGit(['-C', 'no-such-folder', ...gitArguments]),
      );

    expect(read).toThrow(/cannot change to 'no-such-folder'/u);
  });
});

describe('isAncestor', () => {
  test('reads the original history when the repository has a graft', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();
    const { folder } = repository;
    const gitFolder = join(folder, '.git');

    const runGit: RunGit = (gitArguments, environment) =>
      runGitProcess([`--git-dir=${gitFolder}`, ...gitArguments], environment);

    mkdirSync(join(folder, '.git/info'), { recursive: true });
    writeFileSync(join(folder, '.git/info/grafts'), `${newBase} ${oldHead}\n`);

    expect({
      ancestor: isAncestor(oldHead, newBase, runGit),
      commits: listCommits(oldBase, newBase, runGit),
      paths: listTouchedPaths(newBase, runGit),
    }).toEqual({ ancestor: false, commits: [newBase], paths: ['main.txt'] });
  });

  test('says yes for a commit that the other one holds, and for the same commit', () => {
    const { repository, oldBase, oldHead } = makeRebase();

    expect([
      isAncestor(oldBase, oldHead, repository.runGit),
      isAncestor(oldHead, oldHead, repository.runGit),
    ]).toEqual([true, true]);
  });

  test('says no for a commit that the other one lacks', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();

    expect([
      isAncestor(oldHead, oldBase, repository.runGit),
      isAncestor(oldHead, newBase, repository.runGit),
    ]).toEqual([false, false]);
  });

  test('passes on the failure for a commit that the repository lacks', () => {
    const { repository, oldHead } = makeRebase();

    expect(() => isAncestor('1'.repeat(40), oldHead, repository.runGit)).toThrow(
      /Not a valid commit name/u,
    );
  });
});

describe('listCommits', () => {
  test('lists the commits that a head holds and a base lacks, the oldest first', () => {
    const { repository, oldBase, oldHead } = makeRebase();
    const first = repository.runGit(['rev-parse', `${oldHead}^`]).trim();

    expect(listCommits(oldBase, oldHead, repository.runGit)).toEqual([first, oldHead]);
  });

  test('lists nothing when the head holds no commit of its own', () => {
    const { repository, oldHead } = makeRebase();

    expect(listCommits(oldHead, oldHead, repository.runGit)).toEqual([]);
  });
});

describe('listTouchedPaths', () => {
  test('lists both paths of a rename', () => {
    const { repository } = makeRebase();

    repository.runGit(['mv', 'two.txt', 'renamed two.txt']);
    repository.runGit(['commit', '--quiet', '-m', 'rename two']);

    expect(listTouchedPaths(repository.head(), repository.runGit)).toEqual([
      'renamed two.txt',
      'two.txt',
    ]);
  });

  test('lists the files of a commit without a parent', () => {
    const { repository, oldBase } = makeRebase();

    expect(listTouchedPaths(oldBase, repository.runGit)).toEqual(['base.txt']);
  });

  test('lists what a merge commit changes against each of its parents', () => {
    const { repository, oldHead } = makeRebase();

    repository.runGit(['switch', '--quiet', 'main']);
    repository.runGit(['merge', '--quiet', '--no-ff', '-m', 'merge layer', oldHead]);

    expect(listTouchedPaths(repository.head(), repository.runGit)).toEqual([
      'one.txt',
      'two.txt',
      'main.txt',
    ]);
  });

  test('lists a file in a folder by its whole path', () => {
    const { repository } = makeRebase();

    mkdirSync(join(repository.folder, 'docs/guides'), { recursive: true });
    repository.commit('docs/guides/publish.md', 'guide\n', 'add a guide');

    expect(listTouchedPaths(repository.head(), repository.runGit)).toEqual([
      'docs/guides/publish.md',
    ]);
  });
});

describe('readRemoteHead', () => {
  const url = 'https://github.com/sQVe/fyr';

  test('reads the branch of the remote by its full name, not by a ref that ends in it', () => {
    const calls: string[][] = [];

    const runGit: RunGit = (gitArguments) => {
      calls.push(gitArguments);

      return [
        `${'1'.repeat(40)}\trefs/heads/other/refs/heads/feat/read`,
        `${'2'.repeat(40)}\trefs/heads/feat/read`,
        '',
      ].join('\n');
    };

    expect(readRemoteHead(url, 'feat/read', runGit)).toBe('2'.repeat(40));
    expect(calls).toEqual([['ls-remote', '--refs', url, 'refs/heads/feat/read']]);
  });

  test('reads nothing for a branch that the remote lacks', () => {
    expect(readRemoteHead(url, 'feat/read', () => '')).toBeUndefined();
  });
});
