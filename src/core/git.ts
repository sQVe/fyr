import { devNull } from 'node:os';
import { join } from 'node:path';

import { Context, Effect, Layer, Result, Schema } from 'effect';

import {
  CommandFailureError,
  isCommandError,
  isMissingCommand,
  runCommandResult,
} from './process.ts';

export type RunGit = (gitArguments: string[], environment?: NodeJS.ProcessEnv) => string;

// A full commit ID: SHA-1 or SHA-256 in lowercase hex.
export const commitIdSource = '(?:[0-9a-f]{40}|[0-9a-f]{64})';

export const commitIdPattern = new RegExp(`^${commitIdSource}$`, 'u');

// Exit status 1 is an answer for some calls: `--verify --quiet` finds no object, `merge-tree` finds
// a conflict, `merge-base --is-ancestor` finds no ancestor, and `config --get` finds no value. Git
// exits with another status on an error.
export const exitedWithStatusOne = (error: unknown): boolean => {
  const isGitFailure = error instanceof CommandFailureError || error instanceof GitCommandError;

  return isGitFailure && error.exitStatus === 1;
};

const runGitResult = (gitArguments: readonly string[], environment?: NodeJS.ProcessEnv) =>
  runCommandResult('git', gitArguments, environment);

export const runGitProcess: RunGit = (gitArguments, environment) =>
  Result.getOrThrow(runGitResult(gitArguments, environment));

// `commonFolderAnswer` is what `git rev-parse --path-format=absolute --git-common-dir` prints. Every
// worktree of a repository shares that folder, so state in it covers the repository in each of them.
export const joinStateFolder = (commonFolderAnswer: string, name: string): string =>
  // git ends its answer with one line feed. Any other space at an end belongs to the name.
  join(commonFolderAnswer.replace(/\n$/u, ''), 'fyr', name);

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

const isGitFailure = (error: unknown): error is Error =>
  error instanceof CommandFailureError || isCommandError(error);

// Runs git through `runGit`, which a test may pass in place of the process. A `GitCommandError`, a
// `CommandFailureError`, or a command start/signal error from `runCommandResult` fails in the error
// channel; any other throw is a bug and becomes a defect.
export const runGitWith =
  (runGit: RunGit) =>
  (
    gitArguments: readonly string[],
    environment?: NodeJS.ProcessEnv,
  ): Effect.Effect<string, GitCommandError> =>
    Effect.suspend(() => {
      try {
        return Effect.succeed(runGit([...gitArguments], environment));
      } catch (error) {
        if (error instanceof GitCommandError) {
          return Effect.fail(error);
        }

        if (isGitFailure(error)) {
          return Effect.fail(toGitCommandError(error));
        }

        return Effect.die(error);
      }
    });

export class Git extends Context.Service<
  Git,
  {
    readonly run: (
      gitArguments: readonly string[],
      environment?: NodeJS.ProcessEnv,
    ) => Effect.Effect<string, GitCommandError>;
  }
>()('fyr/core/git/Git') {
  static readonly layer = Layer.succeed(Git, { run: runGitWith(runGitProcess) });
}

// A push sends the objects themselves and their own history, so a check of what a push sends must
// read neither replacements nor grafts.
export const ignoreReplacements = Effect.updateService(Git, (git) => ({
  run: (gitArguments, environment) =>
    git.run(['--no-replace-objects', ...gitArguments], {
      ...environment,
      GIT_GRAFT_FILE: devNull,
    }),
}));

// A bare repository's HEAD names a branch that no checkout holds.
export const readCurrentBranch: Effect.Effect<string | undefined, GitCommandError, Git> =
  Effect.gen(function* () {
    const git = yield* Git;

    if ((yield* git.run(['rev-parse', '--is-bare-repository'])) === 'true\n') {
      return undefined;
    }

    const output = yield* git.run(['branch', '--show-current']);
    const branch = output.endsWith('\n') ? output.slice(0, -1) : output;

    return branch === '' ? undefined : branch;
  });

export const findStateFolder = Effect.fn('findStateFolder')(function* (
  name: string,
): Effect.fn.Return<string, GitCommandError, Git> {
  const git = yield* Git;
  const output = yield* git.run(['rev-parse', '--path-format=absolute', '--git-common-dir']);

  return joinStateFolder(output, name);
});

// The call answers no with `undefined`.
export const catchStatusOne = <Value, Services>(
  effect: Effect.Effect<Value, GitCommandError, Services>,
): Effect.Effect<Value | undefined, GitCommandError, Services> =>
  effect.pipe(Effect.catchIf(exitedWithStatusOne, () => Effect.undefined));

// A name such as `^<commit>` verifies too, and git prints it with its `^`, so only a bare object ID
// names a commit.
export const resolveCommit = Effect.fn('resolveCommit')(function* (
  name: string,
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  const git = yield* Git;
  const revision = `${name}^{commit}`;

  const output = yield* catchStatusOne(
    git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', revision]),
  );

  const commit = (output ?? '').trimEnd();

  return commitIdPattern.test(commit) ? commit : undefined;
});

// git exits 128 for a name that no branch can have.
const refusedBranchNameStatus = 128;

// git prints the name that it checked, and expands a name such as `@{-1}` to another branch, so only
// a name that comes back as given is a branch name.
export const isBranchName = Effect.fn('isBranchName')(function* (
  name: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const git = yield* Git;

  const output = yield* git.run(['check-ref-format', '--branch', name]).pipe(
    Effect.catchIf(
      (error) => error.exitStatus === refusedBranchNameStatus,
      () => Effect.undefined,
    ),
  );

  return output === `${name}\n`;
});

export const isAncestor = Effect.fn('isAncestor')(function* (
  ancestor: string,
  descendant: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const git = yield* Git;

  const output = yield* catchStatusOne(
    git.run(['merge-base', '--is-ancestor', ancestor, descendant]),
  );

  return output !== undefined;
});

const checkedOutHeader = '# branch.oid ';

// `status` is what `git status --porcelain=v2 --branch` prints: header lines that start with `# `,
// then one line per change. The answer is the commit checked out, or `undefined` with any change.
const readUnchangedHead = (status: string): string | undefined => {
  const lines = status.split('\n').filter((line) => line !== '');
  const checkedOutLine = lines.find((line) => line.startsWith(checkedOutHeader));
  const hasChange = lines.some((line) => !line.startsWith('# '));

  return hasChange ? undefined : checkedOutLine?.slice(checkedOutHeader.length);
};

// `git ls-files -v` marks a file that git assumes unchanged with a lowercase letter, and one that git
// skips with `S`. `git status` shows a change of neither.
const hiddenFilePattern = /^(?:[a-z]|S) /u;

// The commit of a checkout with no change and no untracked file, or `undefined` for any other. One
// `git status` call reads the commit and the changes, so a checkout between two reads cannot pass as
// clean. A submodule counts with every change, whatever its `ignore` setting. `git status` skips a
// file that git assumes unchanged or skips, so such a file counts as a change. The listing runs
// after the status, so a file marked between the two calls still counts: the status saw its edit, or
// the listing sees its mark.
const readCleanHead = Effect.fn('readCleanHead')(function* (): Effect.fn.Return<
  string | undefined,
  GitCommandError,
  Git
> {
  const git = yield* Git;

  const status = yield* git.run([
    'status',
    '--porcelain=v2',
    '--branch',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ]);

  const head = readUnchangedHead(status);

  if (head === undefined) {
    return undefined;
  }

  // The `:/` pathspec lists the whole tree, not only the folder fyr runs in.
  const listing = yield* git.run(['ls-files', '-v', '-z', '--', ':/']);
  const entries = listing.split('\0');
  const hasHiddenFile = entries.some((entry) => hiddenFilePattern.test(entry));

  return hasHiddenFile ? undefined : head;
});

// The checkout holds exactly `head`, with no change and no untracked file.
export const isCheckoutAt = Effect.fn('isCheckoutAt')(function* (
  head: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  return (yield* readCleanHead()) === head;
});

// The checkout in `folder` has no change and no untracked file, whatever it has checked out.
export const isCleanCheckout = (folder: string): Effect.Effect<boolean, GitCommandError, Git> =>
  readCleanHead().pipe(
    Effect.map((head) => head !== undefined),
    Effect.updateService(Git, (git) => ({
      run: (gitArguments, environment) => git.run(['-C', folder, ...gitArguments], environment),
    })),
  );
