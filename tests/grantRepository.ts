import { createHash } from 'node:crypto';
import { devNull } from 'node:os';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, FileSystem, Layer } from 'effect';
import type { PlatformError, Scope } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestClock } from 'effect/testing';

import { Git } from '../src/core/git.ts';
import type { GitCommandError } from '../src/core/git.ts';
import { Lock } from '../src/core/lock.ts';
import type { Gh, RunGh } from '../src/core/pr/gh/gh.ts';
import { withGh } from './ghService.ts';

export type GrantServices =
  | Git
  | Gh
  | FileSystem.FileSystem
  | Lock
  | SecureRandom.SecureRandom
  | Scope.Scope;

const grantStartedAt = Date.UTC(2026, 11, 8, 10, 0, 0);

// The token that a start makes with the random bytes of `inGrantRepository`.
export const grantToken = 'ab'.repeat(16);

const answerRepository: RunGh = () =>
  JSON.stringify({
    data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } } },
  });

// A hook that runs the tests sets `GIT_` variables for its own repository, and the user's config
// could set a ceiling.
const isolateGit = (folder: string) => ({
  GIT_DIR: join(folder, '.git'),
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
});

const makeRepository = (ceiling: string | undefined) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: 'fyr-grant-' });
    const git = yield* Git;

    yield* git.run(['init', '--quiet'], isolateGit(folder));

    if (ceiling !== undefined) {
      yield* git.run(['config', 'fyr.grant.max', ceiling], isolateGit(folder));
    }

    return folder;
  });

export const findGrantFile = (folder: string, branch: string): string => {
  const name = createHash('sha256').update(branch).digest('hex');

  return join(folder, '.git', 'fyr', 'grants', `${name}.json`);
};

// Runs `effect` in a new repository whose `fyr.grant.max` is `ceiling`, at `grantStartedAt`, with
// random bytes that make `grantToken`. `runGh` answers gh.
export const inGrantRepository = <Value, Failure>(
  ceiling: string | undefined,
  effect: (folder: string) => Effect.Effect<Value, Failure, GrantServices>,
  runGh: RunGh = answerRepository,
): Effect.Effect<Value, Failure | GitCommandError | PlatformError.PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    const folder = yield* makeRepository(ceiling);

    yield* TestClock.setTime(grantStartedAt);

    return yield* effect(folder).pipe(
      Effect.updateService(Git, (git) => ({
        run: (gitArguments, environment) =>
          git.run(gitArguments, { ...environment, ...isolateGit(folder) }),
      })),
    );
  }).pipe(
    withGh(runGh),
    Effect.provideService(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(0xab)),
    ),
    Effect.provide(Layer.provideMerge(Lock.layer, Layer.merge(Git.layer, NodeFileSystem.layer))),
  );

export const readGrantFile = (
  folder: string,
  branch: string,
): Effect.Effect<unknown, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const text = yield* fileSystem.readFileString(findGrantFile(folder, branch));

    return JSON.parse(text) as unknown;
  });
