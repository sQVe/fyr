import { Effect } from 'effect';

import { catchStatusOne, Git, ignoreReplacements, resolveCommit } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { escapeValue } from '../../publish/publish.ts';
import { findFetchRemotes } from '../parent/fetchRemotes.ts';

export type VerificationFilesResult =
  | { outcome: 'checked'; files: string[] }
  | { outcome: 'unknown'; reason: string };

export interface VerificationFilesRequest {
  // The repository on GitHub that holds the base branch.
  repositoryUrl: string;
  base: string;
  head: string;
}

// A pattern matches at any depth: one that ends in `/` a folder, one that ends in `*` the start of
// a file name, and any other a whole file name.
export const verificationPatterns = [
  '.github/workflows/',
  'stomme.toml',
  'knip.json',
  'stryker*',
  'vitest*',
  'vite.config.*',
  'sgconfig.yml',
  'ast-grep/',
  '.dependency-cruiser*',
  'CODEOWNERS',
  'tests/laws/',
];

const matchesPattern = (path: string, pattern: string): boolean => {
  if (pattern.endsWith('/')) {
    return `/${path}`.includes(`/${pattern}`);
  }

  const name = path.slice(path.lastIndexOf('/') + 1);

  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
};

export const isVerificationFile = (path: string): boolean =>
  verificationPatterns.some((pattern) => matchesPattern(path, pattern));

export const describeVerificationNotes = (result: VerificationFilesResult): string[] => {
  if (result.outcome === 'unknown') {
    return [`Verification files: unknown (${escapeValue(result.reason)})`];
  }

  return result.files.map((file) => `Verification file: ${escapeValue(file)}`);
};

// A local base branch can be behind the base on GitHub, so a tracking branch of the base repository
// comes first. A remote that fetches from a fork tracks the base of the fork.
const resolveBaseCommit = Effect.fn('resolveBaseCommit')(function* ({
  repositoryUrl,
  base,
}: VerificationFilesRequest): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  const remotes = yield* findFetchRemotes(repositoryUrl);

  for (const remote of remotes) {
    const tracked = yield* resolveCommit(`refs/remotes/${remote}/${base}`);

    if (tracked !== undefined) {
      return tracked;
    }
  }

  return yield* resolveCommit(`refs/heads/${base}`);
});

// `diff-tree` ignores the user's diff settings, which can hide paths or stop `git diff`.
// `--no-renames` lists the old path of a file that moved out of a watched folder.
const readChangedPaths = Effect.fn('readChangedPaths')(function* (
  mergeBase: string,
  head: string,
): Effect.fn.Return<string[], GitCommandError, Git> {
  const git = yield* Git;
  const options = ['-r', '--no-renames', '--name-only', '-z'];
  const output = yield* git.run(['diff-tree', ...options, mergeBase, head]);

  return output.split('\0');
});

export const readVerificationFiles: (
  request: VerificationFilesRequest,
) => Effect.Effect<VerificationFilesResult, GitCommandError, Git> = Effect.fn(
  'readVerificationFiles',
)(function* (request: VerificationFilesRequest) {
  const baseCommit = yield* resolveBaseCommit(request);

  if (baseCommit === undefined) {
    return {
      outcome: 'unknown' as const,
      reason: `base branch ${request.base} is not in this repository`,
    };
  }

  const git = yield* Git;
  const mergeBaseOutput = yield* catchStatusOne(git.run(['merge-base', baseCommit, request.head]));

  if (mergeBaseOutput === undefined) {
    return { outcome: 'unknown' as const, reason: `no merge base with ${request.base}` };
  }

  const changedPaths = yield* readChangedPaths(mergeBaseOutput.trimEnd(), request.head);

  return { outcome: 'checked' as const, files: changedPaths.filter(isVerificationFile) };
}, ignoreReplacements);
