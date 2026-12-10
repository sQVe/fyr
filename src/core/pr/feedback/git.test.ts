import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withGit } from '../../../../tests/gitService.ts';
import { makeRebase } from '../../../../tests/rebaseRepository.ts';
import { GitCommandError, runGitProcess } from '../../git.ts';
import type { RunGit } from '../../git.ts';
import { findLockFolder, isAncestor, readRemoteHead, resolveCommit } from './git.ts';

describe('findLockFolder', () => {
  it.effect('names a folder in the git folder that all worktrees share', () =>
    Effect.gen(function* () {
      const { repository } = makeRebase();

      repository.runGit(['worktree', 'add', '--quiet', '--detach', 'other']);

      const fromWorktree = yield* findLockFolder.pipe(
        withGit((gitArguments) => repository.runGit(['-C', 'other', ...gitArguments])),
      );

      expect(fromWorktree).toBe(join(repository.folder, '.git/fyr/pr-feedback'));
    }),
  );

  it.effect('drops only the line feed that ends the answer of git', () =>
    Effect.gen(function* () {
      const folder = yield* findLockFolder.pipe(withGit(() => '/tmp/odd\nname/.git\n'));

      expect(folder).toBe('/tmp/odd\nname/.git/fyr/pr-feedback');
    }),
  );
});

describe('resolveCommit', () => {
  it.effect('gives the full SHA of a commit that a short SHA names', () =>
    Effect.gen(function* () {
      const { repository, oldHead } = makeRebase();

      expect(yield* resolveCommit(oldHead.slice(0, 7)).pipe(withGit(repository.runGit))).toBe(
        oldHead,
      );
    }),
  );

  it.effect('gives nothing for a SHA that names no object', () =>
    Effect.gen(function* () {
      const { repository } = makeRebase();

      expect(yield* resolveCommit('1'.repeat(40)).pipe(withGit(repository.runGit))).toBeUndefined();
    }),
  );

  it.effect('gives nothing for a SHA that names a tree', () =>
    Effect.gen(function* () {
      const { repository } = makeRebase();
      const tree = repository.runGit(['rev-parse', 'HEAD^{tree}']).trim();

      expect(yield* resolveCommit(tree).pipe(withGit(repository.runGit))).toBeUndefined();
    }),
  );

  it.effect('reads the commit itself, not the one that replaces it', () =>
    Effect.gen(function* () {
      const { repository, oldBase, oldHead } = makeRebase();

      repository.runGit(['replace', oldHead, oldBase]);

      expect(yield* resolveCommit(oldHead).pipe(withGit(repository.runGit))).toBe(oldHead);
    }),
  );

  it.effect('passes on a failure of git that is no answer', () =>
    Effect.gen(function* () {
      const { repository, oldHead } = makeRebase();

      const failure = yield* resolveCommit(oldHead).pipe(
        withGit((gitArguments) => repository.runGit(['-C', 'no-such-folder', ...gitArguments])),
        Effect.flip,
      );

      expect(failure).toBeInstanceOf(GitCommandError);
      expect(failure.message).toMatch(/cannot change to 'no-such-folder'/u);
    }),
  );
});

describe('isAncestor', () => {
  it.effect('reads the original history when the repository has a graft', () =>
    Effect.gen(function* () {
      const { repository, oldHead, newBase } = makeRebase();
      const { folder } = repository;
      const gitFolder = join(folder, '.git');

      const runGit: RunGit = (gitArguments, environment) =>
        runGitProcess([`--git-dir=${gitFolder}`, ...gitArguments], environment);

      mkdirSync(join(folder, '.git/info'), { recursive: true });
      writeFileSync(join(folder, '.git/info/grafts'), `${newBase} ${oldHead}\n`);

      expect(yield* isAncestor(oldHead, newBase).pipe(withGit(runGit))).toBe(false);
    }),
  );

  it.effect('says yes for a commit that the other one holds, and for the same commit', () =>
    Effect.gen(function* () {
      const { repository, oldBase, oldHead } = makeRebase();

      const answers = yield* Effect.all([
        isAncestor(oldBase, oldHead),
        isAncestor(oldHead, oldHead),
      ]).pipe(withGit(repository.runGit));

      expect(answers).toEqual([true, true]);
    }),
  );

  it.effect('says no for a commit that the other one lacks', () =>
    Effect.gen(function* () {
      const { repository, oldBase, oldHead, newBase } = makeRebase();

      const answers = yield* Effect.all([
        isAncestor(oldHead, oldBase),
        isAncestor(oldHead, newBase),
      ]).pipe(withGit(repository.runGit));

      expect(answers).toEqual([false, false]);
    }),
  );

  it.effect('passes on the failure for a commit that the repository lacks', () =>
    Effect.gen(function* () {
      const { repository, oldHead } = makeRebase();

      const failure = yield* isAncestor('1'.repeat(40), oldHead).pipe(
        withGit(repository.runGit),
        Effect.flip,
      );

      expect(failure.message).toMatch(/Not a valid commit name/u);
    }),
  );
});

describe('readRemoteHead', () => {
  const url = 'https://github.com/sQVe/fyr';

  it.effect('reads the branch of the remote by its full name, not by a ref that ends in it', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const runGit: RunGit = (gitArguments) => {
        calls.push(gitArguments);

        return [
          `${'1'.repeat(40)}\trefs/heads/other/refs/heads/feat/read`,
          `${'2'.repeat(40)}\trefs/heads/feat/read`,
          '',
        ].join('\n');
      };

      expect(yield* readRemoteHead(url, 'feat/read').pipe(withGit(runGit))).toBe('2'.repeat(40));
      expect(calls).toEqual([['ls-remote', '--refs', url, 'refs/heads/feat/read']]);
    }),
  );

  it.effect('reads nothing for a branch that the remote lacks', () =>
    Effect.gen(function* () {
      expect(yield* readRemoteHead(url, 'feat/read').pipe(withGit(() => ''))).toBeUndefined();
    }),
  );
});
