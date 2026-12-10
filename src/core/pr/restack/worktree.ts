import { join } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

import { Git, isCleanCheckout } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';

export type RestackError = GitCommandError | PlatformError.PlatformError;

export type RestackServices = Git | FileSystem.FileSystem;

interface LayerWorktree {
  folder: string;
  // The ref of the rebase in progress there, which leaves the worktree on no branch.
  rebasingRef: string | undefined;
}

type ReadyWorktree = { folder: string } | { reason: string };

// git ends its answer with one line feed, and a path can hold more of them.
const readGitPath = Effect.fn('readGitPath')(function* (
  folder: string,
  name: string,
): Effect.fn.Return<string, GitCommandError, Git> {
  const git = yield* Git;
  const gitPath = ['rev-parse', '--path-format=absolute', '--git-path', name];
  const output = yield* git.run(['-C', folder, ...gitPath]);

  return output.replace(/\n$/u, '');
});

const readStateFile = Effect.fn('readStateFile')(function* (
  folder: string,
  name: string,
): Effect.fn.Return<string | undefined, RestackError, RestackServices> {
  const files = yield* FileSystem.FileSystem;
  const path = yield* readGitPath(folder, name);

  if (!(yield* files.exists(path))) {
    return undefined;
  }

  const text = yield* files.readFileString(path);

  // A branch name can end in a space that is no line feed, such as a nonbreaking one.
  return text.replace(/\n$/u, '');
});

// git keeps the state of a rebase in one of two folders, by its backend.
const rebaseStateFolders = ['rebase-merge', 'rebase-apply'];

export const readRebasingRef = Effect.fn('readRebasingRef')(function* (
  folder: string,
): Effect.fn.Return<string | undefined, RestackError, RestackServices> {
  for (const state of rebaseStateFolders) {
    const headName = yield* readStateFile(folder, `${state}/head-name`);

    if (headName !== undefined) {
      return headName;
    }
  }

  return undefined;
});

// git moves each branch of this file when the rebase ends, whatever `rebase.updateRefs` says then.
export const hasQueuedRefUpdates = Effect.fn('hasQueuedRefUpdates')(function* (
  folder: string,
): Effect.fn.Return<boolean, RestackError, RestackServices> {
  const queued = yield* readStateFile(folder, 'rebase-merge/update-refs');

  return queued !== undefined && queued !== '';
});

// A line of a todo that picks a commit, is blank or is a comment.
const pickLinePattern = /^(?:(?:pick|p) |#|\s*$)/u;

// `--continue` runs every step that is left in the todo, and a step such as `exec` can move any
// branch. A rebase of the apply backend has no todo.
export const hasOtherStepsThanPicks = Effect.fn('hasOtherStepsThanPicks')(function* (
  folder: string,
): Effect.fn.Return<boolean, RestackError, RestackServices> {
  const todo = yield* readStateFile(folder, 'rebase-merge/git-rebase-todo');
  const lines = todo?.split('\n') ?? [];

  return lines.some((line) => !pickLinePattern.test(line));
});

const readFolder = (record: string[]): string => String(record[0]).slice('worktree '.length);

// `gitOptions` picks the folder that git runs in, such as `-C <folder>`.
const readCommonFolder = Effect.fn('readCommonFolder')(function* (
  gitOptions: string[],
): Effect.fn.Return<string, GitCommandError, Git> {
  const git = yield* Git;
  const commonFolder = ['rev-parse', '--path-format=absolute', '--git-common-dir'];

  return yield* git.run([...gitOptions, ...commonFolder]);
});

const exitedWithStatus = (error: GitCommandError) => error.exitStatus !== null;

// A folder that is gone, or that git refuses to run in, holds no repository. A git that did not run
// there fails the call.
const holdsRepository = Effect.fn('holdsRepository')(function* (
  folder: string,
  commonFolder: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const readFolderCommon = readCommonFolder(['-C', folder]);

  const folderCommon = yield* readFolderCommon.pipe(
    Effect.catchIf(exitedWithStatus, () => Effect.undefined),
  );

  return folderCommon === commonFolder;
});

// A linked worktree without its `.git` entry can sit inside another checkout of this repository,
// where git answers for that checkout. git can list the main worktree, which comes first, by its git
// folder, so that one needs no `.git` entry.
const hasOwnLink = (record: string[], records: string[][]) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const isMain = record === records[0];

    return isMain || (yield* files.exists(join(readFolder(record), '.git')));
  });

// A listed worktree can be gone, have lost its `.git` entry, or be a folder that another repository
// now holds: git calls none of these prunable when the worktree is locked. Only a folder whose
// repository is this one can take a rebase.
const listWorktrees = Effect.fn('listWorktrees')(function* (): Effect.fn.Return<
  string[][],
  RestackError,
  RestackServices
> {
  const git = yield* Git;
  const listing = yield* git.run(['worktree', 'list', '--porcelain', '-z']);
  const records = listing.split('\0\0').map((record) => record.split('\0'));
  const kept = records.filter((record) => !record.some((line) => line.startsWith('prunable')));
  const commonFolder = yield* readCommonFolder([]);

  const linked = yield* Effect.filter(kept, (record) => hasOwnLink(record, records));

  return yield* Effect.filter(linked, (record) =>
    holdsRepository(readFolder(record), commonFolder),
  );
});

export const findWorktree = Effect.fn('findWorktree')(function* (
  branch: string,
): Effect.fn.Return<LayerWorktree | undefined, RestackError, RestackServices> {
  const records = yield* listWorktrees();
  const ref = `refs/heads/${branch}`;
  const checkedOut = records.find((record) => record.includes(`branch ${ref}`));

  if (checkedOut !== undefined) {
    const folder = readFolder(checkedOut);

    return { folder, rebasingRef: yield* readRebasingRef(folder) };
  }

  for (const record of records.filter((entry) => entry.includes('detached'))) {
    const folder = readFolder(record);

    if ((yield* readRebasingRef(folder)) === ref) {
      return { folder, rebasingRef: ref };
    }
  }

  return undefined;
});

// A layer whose worktree cannot take a rebase is held, also when it needs none.
export const findReadyWorktree = Effect.fn('findReadyWorktree')(function* (
  branch: string,
): Effect.fn.Return<ReadyWorktree, RestackError, RestackServices> {
  const worktree = yield* findWorktree(branch);

  if (worktree === undefined) {
    return { reason: `no worktree holds the branch ${branch}` };
  }

  if (worktree.rebasingRef !== undefined) {
    return { reason: 'a rebase is in progress in its worktree' };
  }

  const { folder } = worktree;

  if (!(yield* isCleanCheckout(folder))) {
    return { reason: 'its worktree has uncommitted changes' };
  }

  return { folder };
});
