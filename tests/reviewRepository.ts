import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, FileSystem, Layer } from 'effect';
import type { PlatformError, Scope } from 'effect';
import { SecureRandom } from 'effect/crypto';

import { Git, GitCommandError } from '../src/core/git.ts';
import { Lock } from '../src/core/lock.ts';
import type { Finding } from '../src/core/review/record.ts';
import { recordReview } from '../src/core/review/review.ts';
import type { ReviewError } from '../src/core/review/review.ts';

// A linear history, oldest first, and commits that no branch of it holds. `changes` holds the
// change lines of `git status --porcelain=v2`.
export interface FakeHistory {
  commits: readonly string[];
  outside: readonly string[];
  head: string | undefined;
  changes: string;
}

export type ReviewServices =
  | Git
  | FileSystem.FileSystem
  | Lock
  | SecureRandom.SecureRandom
  | Scope.Scope;

type ConfirmedFinding = Extract<Finding, { status: 'confirmed' }>;

export const makeFinding = (
  id: string,
  fields: Partial<ConfirmedFinding> = {},
): ConfirmedFinding => ({
  id,
  place: 'src/owner.ts:1',
  status: 'confirmed',
  rating: 'low',
  writeSafety: false,
  origin: 'added',
  ...fields,
});

export const commitAt = (position: number): string => String(position).repeat(40);

// The abbreviation that git accepts for the commit, as an agent may pass it.
export const shortCommitAt = (position: number): string => commitAt(position).slice(0, 7);

export const outsideCommit = 'e'.repeat(40);

export const linearHistory: FakeHistory = {
  commits: [1, 2, 3, 4, 5].map(commitAt),
  outside: [outsideCommit],
  head: commitAt(5),
  changes: '',
};

const minimumPrefixLength = 4;

const quietMiss = new GitCommandError({ message: '', exitStatus: 1, isToolMissing: false });

const findCommit = (history: FakeHistory, name: string): string | undefined => {
  if (name === 'HEAD') {
    return history.head;
  }

  const known = [...history.commits, ...history.outside];
  const isPrefix = name.length >= minimumPrefixLength;

  return isPrefix ? known.find((commit) => commit.startsWith(name)) : undefined;
};

// Only a commit of the history descends from the commits before it.
const isAncestor = (history: FakeHistory, ancestor: string, descendant: string): boolean => {
  const ancestorPosition = history.commits.indexOf(ancestor);
  const descendantPosition = history.commits.indexOf(descendant);
  const areBothInHistory = ancestorPosition !== -1 && descendantPosition !== -1;
  const isEarlierInHistory = areBothInHistory && ancestorPosition <= descendantPosition;

  return ancestor === descendant || isEarlierInHistory;
};

const commitSuffix = '^{commit}';

// Answers the git calls of the review records from `history`, with `commonFolder` as the folder
// that every worktree shares. Any other call is a bug of the test.
const answerGit = (
  commonFolder: string,
  history: FakeHistory,
  receivedArguments: readonly string[],
): Effect.Effect<string, GitCommandError> => {
  // The fake history has no replacement or graft, so the option that turns them off changes
  // nothing.
  const gitArguments = receivedArguments.filter((argument) => argument !== '--no-replace-objects');
  const call = gitArguments.join(' ');

  if (call === 'rev-parse --path-format=absolute --git-common-dir') {
    return Effect.succeed(`${commonFolder}\n`);
  }

  if (call === 'status --porcelain=v2 --branch --untracked-files=all --ignore-submodules=none') {
    const checkedOut = history.head ?? '(initial)';

    return Effect.succeed(`# branch.oid ${checkedOut}\n# branch.head topic\n${history.changes}`);
  }

  // The fake history has no replacement ref.
  if (call === 'for-each-ref --count=1 refs/replace/') {
    return Effect.succeed('');
  }

  // No file of the fake index is assumed unchanged.
  if (call === 'ls-files -v -z -- :/') {
    return Effect.succeed('H base.txt\0');
  }

  const [command, option, , ...rest] = gitArguments;

  if (command === 'rev-parse' && option === '--verify' && rest.length === 2) {
    const revision = rest[1] ?? '';
    const name = revision.endsWith(commitSuffix) ? revision.slice(0, -commitSuffix.length) : '';
    const commit = findCommit(history, name);

    return commit === undefined ? Effect.fail(quietMiss) : Effect.succeed(`${commit}\n`);
  }

  // Every commit of the fake history adds one file, which is named for its position.
  if (command === 'diff' && option === '--name-only' && gitArguments.includes('--diff-filter=A')) {
    const [base = '', head = ''] = gitArguments.slice(-2);
    const positions = [history.commits.indexOf(base), history.commits.indexOf(head)];
    const added = history.commits.slice((positions[0] ?? 0) + 1, (positions[1] ?? 0) + 1);

    // The third commit also adds a file whose name ends like a line of `old.ts`.
    const files = added.flatMap((commit) => {
      const name = `added-${commit[0] ?? ''}.ts\0`;

      return commit === commitAt(3) ? [name, 'old.ts:9\0'] : [name];
    });

    return Effect.succeed(files.join(''));
  }

  if (command === 'ls-tree') {
    const files = history.commits.map((commit) => `added-${commit[0] ?? ''}.ts`);

    return Effect.succeed(
      [...files, 'old.ts', 'old.ts:9', 'added-3.ts:1', 'src/owner.ts', ''].join('\0'),
    );
  }

  if (command === 'merge-base' && option === '--is-ancestor') {
    const [ancestor = '', descendant = ''] = gitArguments.slice(2);

    return isAncestor(history, ancestor, descendant) ? Effect.succeed('') : Effect.fail(quietMiss);
  }

  return Effect.die(new Error(`unexpected git call: git ${call}`));
};

// The checkout of each running fake repository, by its common folder, so a test can move it.
const checkouts = new Map<string, FakeHistory>();

// Runs `effect` with the fake checkout at `commit` and no change, as a round is recorded at its
// head, then puts the checkout back.
export const atCheckout = <Value, Failure, Services>(
  commonFolder: string,
  commit: string,
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<Value, Failure, Services> =>
  Effect.suspend(() => {
    const checkout = checkouts.get(commonFolder);

    if (checkout === undefined) {
      return Effect.die(new Error(`no fake repository at ${commonFolder}`));
    }

    const before = { head: checkout.head, changes: checkout.changes };

    checkout.head = findCommit(checkout, commit) ?? commit;
    checkout.changes = '';

    return effect.pipe(Effect.ensuring(Effect.sync(() => Object.assign(checkout, before))));
  });

export const findReviewFolder = (commonFolder: string): string =>
  join(commonFolder, 'fyr', 'reviews');

export const writeReport = (
  commonFolder: string,
  name: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = findReviewFolder(commonFolder);
    const report = join(folder, name);

    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* fileSystem.writeFileString(report, '# Review\n');

    return report;
  });

export const readRecordFile = (
  commonFolder: string,
  name: string,
): Effect.Effect<unknown, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const text = yield* fileSystem.readFileString(join(findReviewFolder(commonFolder), name));

    return JSON.parse(text) as unknown;
  });

export const listReviewFiles = (
  commonFolder: string,
): Effect.Effect<string[], PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem.readDirectory(findReviewFolder(commonFolder));

    return names.toSorted();
  });

// Runs `effect` with real files in a new folder, which stands for the common folder of a
// repository whose git `history` answers.
export const inReviewRepository = <Value, Failure>(
  history: FakeHistory,
  effect: (commonFolder: string) => Effect.Effect<Value, Failure, ReviewServices>,
): Effect.Effect<Value, Failure | PlatformError.PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const commonFolder = yield* fileSystem.makeTempDirectoryScoped({ prefix: 'fyr-review-' });
    const realFolder = yield* fileSystem.realPath(commonFolder);
    const checkout = { ...history };

    checkouts.set(realFolder, checkout);

    return yield* effect(realFolder).pipe(
      Effect.provideService(Git, {
        run: (gitArguments) => answerGit(realFolder, checkout, gitArguments),
      }),
      Effect.ensuring(Effect.sync(() => checkouts.delete(realFolder))),
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.provideMerge(Lock.layer, NodeFileSystem.layer),
        SecureRandom.layerWebCrypto,
      ),
    ),
  );

export const wholeRangeName = `${commitAt(1)}..${commitAt(3)}.md`;

export const wholeRecordName = `${commitAt(1)}..${commitAt(3)}.json`;

export const nextName = `${commitAt(1)}..${commitAt(5)}.md`;

export const nextRecordName = `${commitAt(1)}..${commitAt(5)}.json`;

// Records a round with the fake checkout at its head.
export const recordAtHead = (
  commonFolder: string,
  request: Parameters<typeof recordReview>[0],
): ReturnType<typeof recordReview> => atCheckout(commonFolder, request.head, recordReview(request));

// Records a whole-range round of commits 1 to 3 with findings 1 and 2, and an incremental round to
// commit 5 with finding Unsure 1, and returns the report of the second.
export const recordTwoRounds = (
  commonFolder: string,
): Effect.Effect<string, ReviewError | PlatformError.PlatformError, ReviewServices> =>
  Effect.gen(function* () {
    const firstReport = yield* writeReport(commonFolder, wholeRangeName);
    const nextReport = yield* writeReport(commonFolder, nextName);

    yield* recordAtHead(commonFolder, {
      report: firstReport,
      base: commitAt(1),
      head: commitAt(3),
      from: commitAt(1),
      status: 'complete',
      independent: true,
      findings: [makeFinding('1'), makeFinding('2')],
    });

    yield* recordAtHead(commonFolder, {
      report: nextReport,
      base: commitAt(1),
      head: commitAt(5),
      from: commitAt(3),
      status: 'complete',
      independent: true,
      findings: [makeFinding('Unsure 1')],
    });

    return nextReport;
  });
