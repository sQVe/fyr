import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { join } from 'node:path';
import { env } from 'node:process';

import { Context, Effect, Layer, Result, Schema } from 'effect';

import { CommandFailureError, hasErrorCode, isMissingCommand } from './process.ts';

export type RunGit = (gitArguments: string[], environment?: NodeJS.ProcessEnv) => string;

// Exit status 1 is an answer for some calls: `--verify --quiet` finds no object, and `merge-tree`
// finds a conflict. Git exits with another status on an error.
export const exitedWithStatusOne = (error: unknown): boolean =>
  error instanceof CommandFailureError && error.exitStatus === 1;

const maxOutputBytes = 1_073_741_824;

const isPermissionDenied = (error: unknown): error is Error =>
  hasErrorCode(error, 'ERR_ACCESS_DENIED');

const runGitResult = (gitArguments: readonly string[], environment?: NodeJS.ProcessEnv) => {
  const commandEnvironment = { ...env, ...environment };
  const commandArguments = [...gitArguments];
  let result: SpawnSyncReturns<string>;

  try {
    result = spawnSync('git', commandArguments, {
      encoding: 'utf8',
      env: commandEnvironment,
      maxBuffer: maxOutputBytes,
    });
  } catch (error) {
    if (isPermissionDenied(error)) {
      return Result.fail(error);
    }

    throw error;
  }

  if (result.error !== undefined) {
    return Result.fail(
      new Error(`git could not start: ${result.error.message}`, { cause: result.error }),
    );
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || `git exited with status ${result.status}`;

    const failure =
      result.status === null ? new Error(detail) : new CommandFailureError(detail, result.status);

    return Result.fail(failure);
  }

  return Result.succeed(result.stdout);
};

export const runGitProcess: RunGit = (gitArguments, environment) =>
  Result.getOrThrow(runGitResult(gitArguments, environment));

// `commonFolderAnswer` is what `git rev-parse --path-format=absolute --git-common-dir` prints. Every
// worktree of a repository shares that folder, so state in it covers the repository in each of them.
export const joinStateFolder = (commonFolderAnswer: string, name: string): string =>
  // git ends its answer with one line feed. Any other space at an end belongs to the name.
  join(commonFolderAnswer.replace(/\n$/u, ''), 'fyr', name);

// A bare repository's HEAD names a branch that no checkout holds.
export const readCurrentBranch = (runGit: RunGit): string | undefined => {
  if (runGit(['rev-parse', '--is-bare-repository']) === 'true\n') {
    return undefined;
  }

  const output = runGit(['branch', '--show-current']);
  const branch = output.endsWith('\n') ? output.slice(0, -1) : output;

  return branch === '' ? undefined : branch;
};

export class GitCommandError extends Schema.TaggedError<
  GitCommandError,
  { readonly brand: unique symbol }
>()('GitCommandError', {
  message: Schema.String,
  exitStatus: Schema.NullOr(Schema.Int),
  isToolMissing: Schema.Boolean,
}) {}

// A failure with no exit status ended before git did, as when git could not start or a signal ended
// it.
const toGitCommandError = (error: Error): GitCommandError => {
  const exitStatus = error instanceof CommandFailureError ? error.exitStatus : null;

  return new GitCommandError({
    message: error.message,
    exitStatus,
    isToolMissing: isMissingCommand(error),
  });
};

export class Git extends Context.Service<
  Git,
  {
    readonly run: (
      gitArguments: readonly string[],
      environment?: NodeJS.ProcessEnv,
    ) => Effect.Effect<string, GitCommandError>;
  }
>()('fyr/core/git/Git') {
  static readonly layer = Layer.succeed(Git, {
    run: (gitArguments, environment) =>
      Effect.suspend(() => {
        const result = runGitResult(gitArguments, environment);

        return Effect.fromResult(Result.mapError(result, toGitCommandError));
      }),
  });
}

export const findStateFolder = Effect.fn('findStateFolder')(function* (
  name: string,
): Effect.fn.Return<string, GitCommandError, Git> {
  const git = yield* Git;
  const output = yield* git.run(['rev-parse', '--path-format=absolute', '--git-common-dir']);

  return joinStateFolder(output, name);
});
