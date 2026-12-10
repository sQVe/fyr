import { dirname, join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { describe, expect, it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';

import { withGit } from '../../../../tests/gitService.ts';
import { GitCommandError } from '../../git.ts';
import type { RunGit } from '../../git.ts';
import {
  findWorktree,
  hasOtherStepsThanPicks,
  hasQueuedRefUpdates,
  readRebasingRef,
} from './worktree.ts';

// Answers the path of one rebase state file in `gitFolder`, as `git rev-parse --git-path` does.
const answerGitPath =
  (gitFolder: string): RunGit =>
  (gitArguments) =>
    `${join(gitFolder, String(gitArguments.at(-1)))}\n`;

const writeState = Effect.fn('writeState')(function* (state: Record<string, string>) {
  const files = yield* FileSystem.FileSystem;
  const folder = yield* files.makeTempDirectoryScoped();
  const gitFolder = join(folder, 'odd\nname');

  for (const [name, text] of Object.entries(state)) {
    yield* files.makeDirectory(join(gitFolder, dirname(name)), { recursive: true });
    yield* files.writeFileString(join(gitFolder, name), text);
  }

  return gitFolder;
});

describe('readRebasingRef', () => {
  it.effect.each(['rebase-merge', 'rebase-apply'])(
    'reads the %s state under a path that holds a line feed',
    (state) =>
      Effect.gen(function* () {
        const gitFolder = yield* writeState({ [`${state}/head-name`]: 'refs/heads/b\n' });

        const ref = yield* readRebasingRef('layer').pipe(withGit(answerGitPath(gitFolder)));

        expect(ref).toBe('refs/heads/b');
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('readRebasingRef for a branch name with trailing space', () => {
  it.effect('keeps a nonbreaking space at the end of the branch name', () =>
    Effect.gen(function* () {
      const gitFolder = yield* writeState({ 'rebase-merge/head-name': 'refs/heads/b\u00a0\n' });

      const ref = yield* readRebasingRef('layer').pipe(withGit(answerGitPath(gitFolder)));

      expect(ref).toBe('refs/heads/b\u00a0');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('hasQueuedRefUpdates', () => {
  it.effect.each([
    { name: 'an empty file', text: '', expected: false },
    { name: 'a file with a branch', text: 'refs/heads/other\n', expected: true },
  ])('answers $expected for $name', ({ text, expected }) =>
    Effect.gen(function* () {
      const gitFolder = yield* writeState({ 'rebase-merge/update-refs': text });

      const queued = yield* hasQueuedRefUpdates('layer').pipe(withGit(answerGitPath(gitFolder)));

      expect(queued).toBe(expected);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('hasOtherStepsThanPicks', () => {
  it.effect.each([
    { name: 'picks, a blank line and a comment', todo: 'pick 1 # one\np 2 # two\n\n# note\n' },
    { name: 'no line', todo: '' },
  ])('answers false for $name', ({ todo }) =>
    Effect.gen(function* () {
      const gitFolder = yield* writeState({ 'rebase-merge/git-rebase-todo': todo });
      const check = hasOtherStepsThanPicks('layer');

      const answer = yield* check.pipe(withGit(answerGitPath(gitFolder)));

      expect(answer).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    'exec git branch -f other HEAD',
    'x true',
    'break',
    'label onto',
    'reset onto',
    'merge -C 1 side',
    'update-ref refs/heads/other',
    'pickaxe',
  ])('answers true for the step %s after a pick', (step) =>
    Effect.gen(function* () {
      const todo = `pick 1 # one\n${step}\n`;
      const gitFolder = yield* writeState({ 'rebase-merge/git-rebase-todo': todo });
      const check = hasOtherStepsThanPicks('layer');

      const answer = yield* check.pipe(withGit(answerGitPath(gitFolder)));

      expect(answer).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('answers false for a rebase with no todo file', () =>
    Effect.gen(function* () {
      const gitFolder = yield* writeState({ 'rebase-apply/head-name': 'refs/heads/b\n' });
      const check = hasOtherStepsThanPicks('layer');

      const answer = yield* check.pipe(withGit(answerGitPath(gitFolder)));

      expect(answer).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

// Answers the listing with one worktree that holds the branch, and fails the probe in that folder.
const failProbe =
  (failure: GitCommandError): RunGit =>
  (gitArguments) => {
    if (gitArguments[0] === 'worktree') {
      return 'worktree /work\0HEAD 1\0branch refs/heads/b\0\0';
    }

    if (gitArguments[0] === '-C') {
      throw failure;
    }

    return '/work/.git\n';
  };

describe('findWorktree', () => {
  it.effect('fails when git does not run in a listed folder', () =>
    Effect.gen(function* () {
      const killed = new GitCommandError({
        message: 'killed',
        exitStatus: null,
        isToolMissing: false,
      });

      const lookup = yield* findWorktree('b').pipe(withGit(failProbe(killed)), Effect.flip);

      expect(lookup).toBe(killed);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('finds no worktree in a folder where git exits with a status', () =>
    Effect.gen(function* () {
      const refused = new GitCommandError({
        message: 'no repo',
        exitStatus: 128,
        isToolMissing: false,
      });

      const worktree = yield* findWorktree('b').pipe(withGit(failProbe(refused)));

      expect(worktree).toBeUndefined();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
