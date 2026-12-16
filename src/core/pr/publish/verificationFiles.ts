import { Effect } from 'effect';

import { catchStatusOne, Git, ignoreReplacements, resolveCommit } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { toUnicodeEscape } from '../../publish/publish.ts';

export type VerificationFilesResult =
  | { outcome: 'checked'; files: string[] }
  | { outcome: 'unknown'; reason: string };

export interface VerificationFilesRequest {
  base: string;
  head: string;
  remote: string | undefined;
  isSameRepository: boolean;
}

const exactFileNames = new Set(['stomme.toml', 'knip.json', 'sgconfig.yml', 'CODEOWNERS']);

const fileNamePrefixes = ['stryker', 'vitest', '.dependency-cruiser'];

const viteConfigPrefix = 'vite.config.';

const isViteConfigName = (name: string): boolean =>
  name.startsWith(viteConfigPrefix) && name.length > viteConfigPrefix.length;

const isVerificationFileName = (name: string): boolean => {
  if (exactFileNames.has(name) || isViteConfigName(name)) {
    return true;
  }

  return fileNamePrefixes.some((prefix) => name.startsWith(prefix));
};

const isInFolder = (path: string, folder: string): boolean =>
  path.startsWith(`${folder}/`) || path.includes(`/${folder}/`);

const isInVerificationFolder = (path: string): boolean => {
  if (path.startsWith('.github/workflows/')) {
    return true;
  }

  return isInFolder(path, 'ast-grep') || isInFolder(path, 'tests/laws');
};

export const isVerificationFile = (path: string): boolean => {
  const slash = path.lastIndexOf('/');
  const name = slash === -1 ? path : path.slice(slash + 1);

  if (name === '') {
    return false;
  }

  return isVerificationFileName(name) || isInVerificationFolder(path);
};

export const filterVerificationFiles = (paths: readonly string[]): string[] =>
  [...new Set(paths.filter(isVerificationFile))].toSorted();

const escapeLineValue = (value: string): string => value.replaceAll(/\p{Cc}/gu, toUnicodeEscape);

export const describeVerificationNotes = (result: VerificationFilesResult): string[] => {
  if (result.outcome === 'unknown') {
    return [`Verification files: unknown (${escapeLineValue(result.reason)})`];
  }

  return result.files.map((file) => `Verification file: ${escapeLineValue(file)}`);
};

// On the same repository, the remote tracking ref stays fresher than a local branch in worktree
// clones. On a fork, the push remote's base branch belongs to the fork, not the base repository.
const resolveBaseCommit = Effect.fn('resolveBaseCommit')(function* ({
  base,
  remote,
  isSameRepository,
}: Pick<VerificationFilesRequest, 'base' | 'remote' | 'isSameRepository'>): Effect.fn.Return<
  string | undefined,
  GitCommandError,
  Git
> {
  if (isSameRepository && remote !== undefined) {
    const tracked = yield* resolveCommit(`refs/remotes/${remote}/${base}`);

    if (tracked !== undefined) {
      return tracked;
    }
  }

  return yield* resolveCommit(`refs/heads/${base}`);
});

const readChangedPaths = Effect.fn('readChangedPaths')(function* (
  mergeBase: string,
  head: string,
): Effect.fn.Return<string[], GitCommandError, Git> {
  const git = yield* Git;
  // `--no-renames` keeps both the old and new paths so moving a file out of a watched folder is
  // still reported.
  const output = yield* git.run(['diff', '--no-renames', '--name-only', '-z', mergeBase, head]);

  return output.split('\0').filter((path) => path !== '');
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

  return { outcome: 'checked' as const, files: filterVerificationFiles(changedPaths) };
}, ignoreReplacements);
