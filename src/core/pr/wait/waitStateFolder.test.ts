import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import { Git } from '../../git.ts';
import { findStateFolder, StateFolderError } from './wait.ts';

// Git sets these while a hook runs, and they would point git at the repository of the hook.
// Git runs with the variables of the process and these on top, so each of them is unset here.
const otherVariables = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'));
const gitVariables = Object.keys(process.env).filter((name) => name.startsWith('GIT_'));
const gitEnvironment = Object.fromEntries(otherVariables);
const unsetGitVariables = Object.fromEntries(gitVariables.map((name) => [name, undefined]));

const runGit = (folder: string, gitArguments: string[]): void => {
  const identity = ['-c', 'user.name=fyr', '-c', 'user.email=fyr@example.com'];

  const result = spawnSync('git', [...identity, ...gitArguments], {
    cwd: folder,
    encoding: 'utf8',
    env: gitEnvironment,
  });

  if (result.status !== 0) {
    throw new Error(`git ${gitArguments.join(' ')} failed: ${result.stderr}`);
  }
};

// Runs `effect` with a git that runs in `folder` with `environment`, as if fyr ran there.
const withGitIn =
  (folder: string, environment: NodeJS.ProcessEnv) =>
  <Value, Failure>(effect: Effect.Effect<Value, Failure, Git>): Effect.Effect<Value, Failure> =>
    Effect.gen(function* () {
      const git = yield* Git;

      const gitInFolder = {
        run: (gitArguments: readonly string[]) =>
          git.run(['-C', folder, ...gitArguments], environment),
      };

      return yield* effect.pipe(Effect.provideService(Git, gitInFolder));
    }).pipe(Effect.provide(Git.layer));

// A folder whose only program is a `git` that runs `script` with `/bin/sh`.
const makeGitScript = (script: string): string => {
  const folder = makeTemporaryFolder('fyr-wait-git-script-');

  writeFileSync(join(folder, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });

  return folder;
};

describe('findStateFolder', () => {
  it.effect('names a folder inside the git folder of the repository', () =>
    Effect.gen(function* () {
      const repository = makeTemporaryFolder('fyr-wait-repository-');
      runGit(repository, ['init', '--quiet']);
      mkdirSync(join(repository, 'src'));

      const folder = yield* findStateFolder.pipe(
        withGitIn(join(repository, 'src'), unsetGitVariables),
      );

      expect(folder).toBe(join(repository, '.git/fyr/pr-wait'));
    }),
  );

  it.effect('names the same folder from a second worktree of the repository', () =>
    Effect.gen(function* () {
      const repository = makeTemporaryFolder('fyr-wait-repository-');
      const worktree = join(makeTemporaryFolder('fyr-wait-worktree-'), 'feature');
      runGit(repository, ['init', '--quiet']);
      runGit(repository, ['commit', '--quiet', '--allow-empty', '--no-verify', '-m', 'Start']);
      runGit(repository, ['worktree', 'add', '--quiet', worktree]);

      const folder = yield* findStateFolder.pipe(withGitIn(worktree, unsetGitVariables));

      expect(folder).toBe(join(repository, '.git/fyr/pr-wait'));
    }),
  );

  it.effect('keeps a space at the end and a line feed inside the name of the git folder', () =>
    Effect.gen(function* () {
      const repository = makeTemporaryFolder('fyr-wait-repository-');
      const gitFolder = join(makeTemporaryFolder('fyr-wait-git-'), 'git\nfolder ');
      runGit(repository, ['init', '--quiet', '--separate-git-dir', gitFolder]);

      const folder = yield* findStateFolder.pipe(withGitIn(repository, unsetGitVariables));

      expect(folder).toBe(join(gitFolder, 'fyr/pr-wait'));
    }),
  );

  it.effect('fails with the message of git outside a repository', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-no-repository-');
      const environment = { ...unsetGitVariables, GIT_CEILING_DIRECTORIES: folder };
      const failure = yield* Effect.flip(findStateFolder.pipe(withGitIn(folder, environment)));

      expect(failure).toBeInstanceOf(StateFolderError);

      expect(failure.message).toMatch(
        /^git could not find the repository: fatal: not a git repository/u,
      );
    }),
  );

  it.effect('says how git exited when git finds no repository and prints nothing', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-silent-git-');
      const gitFolder = makeGitScript('exit 128');

      const failure = yield* Effect.flip(
        findStateFolder.pipe(withGitIn(folder, { PATH: gitFolder })),
      );

      expect(failure).toEqual(
        new StateFolderError({
          message: 'git could not find the repository: git exited with status 128',
        }),
      );
    }),
  );

  it.effect('names the signal that ended git when git printed nothing', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-ended-git-');
      const gitFolder = makeGitScript('kill -TERM $$');

      const failure = yield* Effect.flip(
        findStateFolder.pipe(withGitIn(folder, { PATH: gitFolder })),
      );

      expect(failure).toEqual(new StateFolderError({ message: 'git was ended by signal SIGTERM' }));
    }),
  );

  it.effect('fails with the spawn error when git is not installed', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-no-git-');

      const failure = yield* Effect.flip(findStateFolder.pipe(withGitIn(folder, { PATH: folder })));

      expect(failure).toEqual(
        new StateFolderError({ message: 'git could not start: spawnSync git ENOENT' }),
      );
    }),
  );
});
