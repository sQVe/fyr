import { Context, Effect, Layer, Schema } from 'effect';

import { CommandFailureError, runCommand } from './process.ts';

export type RunGit = (gitArguments: string[], environment?: NodeJS.ProcessEnv) => string;

// Exit status 1 is an answer for some calls: `--verify --quiet` finds no object, and `merge-tree`
// finds a conflict. Git exits with another status on an error.
export const exitedWithStatusOne = (error: unknown): boolean =>
  error instanceof CommandFailureError && error.exitStatus === 1;

export const runGitProcess: RunGit = (gitArguments, environment) =>
  runCommand('git', gitArguments, environment);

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
>()('GitCommandError', { message: Schema.String, exitStatus: Schema.NullOr(Schema.Int) }) {}

// A failure with no exit status ended before git did, as when git could not start or a signal ended
// it.
const toGitCommandError = (error: unknown): GitCommandError => {
  const exitStatus = error instanceof CommandFailureError ? error.exitStatus : null;
  const message = error instanceof Error ? error.message : String(error);

  return new GitCommandError({ message, exitStatus });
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
      Effect.try({
        try: () => runGitProcess([...gitArguments], environment),
        catch: toGitCommandError,
      }),
  });
}
