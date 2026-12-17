import { Effect } from 'effect';

import { catchStatusOne, Git, ignoreReplacements, resolveCommit } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import { escapeValue } from './describe.ts';

export type VerificationFilesResult =
  | { outcome: 'checked'; files: string[] }
  | { outcome: 'unknown'; reason: string };

interface SentWrite {
  write: { kind: string };
  outcome: string;
}

export interface VerificationFilesRequest {
  base: string;
  // The commit that the base is at on GitHub, or `undefined` when GitHub has no such branch.
  baseHead: string | undefined;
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

export const unknownVerificationFiles = (reason: string): VerificationFilesResult => ({
  outcome: 'unknown',
  reason,
});

// The files were read for the head that the push sends, so a push with an unknown outcome leaves
// them unconfirmed.
export const confirmVerificationFiles = (
  result: VerificationFilesResult,
  reports: readonly SentWrite[],
): VerificationFilesResult => {
  const isPushUnknown = reports.some(
    ({ write, outcome }) => write.kind === 'push' && outcome === 'unknown',
  );

  return isPushUnknown
    ? unknownVerificationFiles('the push may not have reached the branch')
    : result;
};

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

const compareWithBase = Effect.fn('compareWithBase')(function* ({
  base,
  baseHead,
  head,
}: VerificationFilesRequest): Effect.fn.Return<VerificationFilesResult, GitCommandError, Git> {
  if (baseHead === undefined) {
    return unknownVerificationFiles(`GitHub has no branch ${base}`);
  }

  if ((yield* resolveCommit(baseHead)) === undefined) {
    return unknownVerificationFiles(`this repository lacks the latest commit of ${base} on GitHub`);
  }

  const git = yield* Git;
  const shallow = yield* git.run(['rev-parse', '--is-shallow-repository']);

  // The cut history of a shallow clone can hide the newest common ancestor.
  if (shallow.trimEnd() === 'true') {
    return unknownVerificationFiles('this clone is shallow, so its merge base can be wrong');
  }

  const mergeBases = yield* catchStatusOne(git.run(['merge-base', '--all', baseHead, head]));

  if (mergeBases === undefined) {
    return unknownVerificationFiles(`no merge base with ${base}`);
  }

  // A criss-cross history has more than one best merge base, and GitHub may diff with any of them.
  const mergeBaseList = mergeBases.trimEnd().split('\n');

  const changedPaths = yield* Effect.forEach(mergeBaseList, (mergeBase) =>
    readChangedPaths(mergeBase, head),
  );

  const files = [...new Set(changedPaths.flat())].filter(isVerificationFile).toSorted();

  return { outcome: 'checked', files };
});

// A partial clone fetches a missing object on its own, which can wait on the network or fail.
const withoutFetch = Effect.updateService(Git, (git) => ({
  run: (gitArguments, environment) =>
    git.run(gitArguments, { ...environment, GIT_NO_LAZY_FETCH: '1' }),
}));

// The files only inform the reviewer, so a comparison that fails never stops the publish.
export const readVerificationFiles = (
  request: VerificationFilesRequest,
): Effect.Effect<VerificationFilesResult, never, Git> =>
  compareWithBase(request).pipe(
    Effect.catchTag('GitCommandError', ({ message }) =>
      Effect.succeed(unknownVerificationFiles(message)),
    ),
    withoutFetch,
    ignoreReplacements,
  );
