import { Clock, Console, Duration, Effect, Schema } from 'effect';
import type { Scope, FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import { Git, joinStateFolder } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { takeLock } from '../../lock.ts';
import type { LockFiles } from '../../lock.ts';
import {
  findComparedBaseMove,
  reportRead,
  takeNextSnapshot,
  takeStartSnapshot,
} from '../events.ts';
import type { ReadReport, Snapshot } from '../events.ts';
import {
  findBranchPullRequestOf,
  findRepository,
  listBaseChanges,
  listenForEvents,
  readWatchedPullRequest,
} from '../gh/gh.ts';
import type {
  BaseChanges,
  BranchPullRequestError,
  Gh,
  GhCommandError,
  GhResponseError,
  PullRequestFacts,
  Repository,
} from '../gh/gh.ts';
import { describeStatus, isGreen } from '../status.ts';
import { loadSnapshot, saveSnapshot } from './store.ts';
import type { SavedStateError } from './store.ts';

export type WaitCondition = 'ready' | 'green' | 'any-change';

export type WaitOutcome = 'met' | 'merged' | 'closed' | 'needs-action' | 'timed-out';

export interface WaitRequest {
  number: number | undefined;
  condition: WaitCondition;
  timeoutMinutes: number | undefined;
}

// Where the watcher runs: the folder whose repository it finds, and the calls of the file system
// that its lock makes.
export interface WaitPlace {
  workingFolder: string;
  lockFiles: LockFiles;
}

export type WaitError =
  | BranchPullRequestError
  | GhCommandError
  | GhResponseError
  | LockHeldError
  | OtherPullRequestError
  | PlatformError
  | SavedStateError
  | StateFolderError;

interface Watch {
  repository: Repository;
  number: number;
  condition: WaitCondition;
  folder: string;
  // The node ID of the pull request, which names its lock and its saved state.
  id: string;
  url: string;
  deadline: number | undefined;
}

// git found no repository for the working folder, or could not run.
export class StateFolderError extends Schema.TaggedError<
  StateFolderError,
  { readonly brand: unique symbol }
>()('StateFolderError', { message: Schema.String }) {}

// Another process waits for the pull request.
export class LockHeldError extends Schema.TaggedError<
  LockHeldError,
  { readonly brand: unique symbol }
>()('LockHeldError', { message: Schema.String }) {}

// A read returned another pull request than the one the watcher waits for.
export class OtherPullRequestError extends Schema.TaggedError<
  OtherPullRequestError,
  { readonly brand: unique symbol }
>()('OtherPullRequestError', { message: Schema.String }) {}

// An event wakes the watcher at once. The timeout only bounds how late it sees what gh reports no
// event for: a comment in the conversation, or a change made while gh was not listening.
const listenTimeoutSeconds = 60;

// Without events, a read on this interval is the only way to see a check finish.
const pollIntervalSeconds = 30;

const millisecondsPerSecond = 1000;

const millisecondsPerMinute = 60_000;

const nanosecondsPerMillisecond = 1_000_000;

// A failure with no exit status ended before git did, as when git could not start, and its message
// says so.
const toStateFolderError = (error: GitCommandError): StateFolderError => {
  const message =
    error.exitStatus === null
      ? error.message
      : `git could not find the repository: ${error.message}`;

  return new StateFolderError({ message });
};

// Every worktree of a repository shares this folder, so they share the lock of a pull request too.
export const findStateFolder: (
  workingFolder: string,
  environment?: NodeJS.ProcessEnv,
) => Effect.Effect<string, StateFolderError, Git> = Effect.fn('findStateFolder')(
  function* (workingFolder: string, environment?: NodeJS.ProcessEnv) {
    const git = yield* Git;
    const gitArguments = ['-C', workingFolder, 'rev-parse', '--path-format=absolute'];

    return yield* git.run([...gitArguments, '--git-common-dir'], environment);
  },
  Effect.map((output) => joinStateFolder(output, 'pr-wait')),
  Effect.mapError(toStateFolderError),
);

const holds = (condition: WaitCondition, facts: PullRequestFacts, report: ReadReport): boolean => {
  if (condition === 'ready') {
    return describeStatus(facts).isReady;
  }

  return condition === 'green' ? isGreen(facts) : report.hasEvents;
};

const findOutcome = (
  condition: WaitCondition,
  facts: PullRequestFacts,
  report: ReadReport,
): WaitOutcome | undefined => {
  if (facts.state === 'merged') {
    return 'merged';
  }

  if (facts.state === 'closed') {
    return 'closed';
  }

  if (report.needsAction) {
    return 'needs-action';
  }

  return holds(condition, facts, report) ? 'met' : undefined;
};

// The milliseconds on a clock that never goes back.
const readNow: Effect.Effect<number> = Clock.monotonicTimeNanos.pipe(
  Effect.map((nanoseconds) => Number(nanoseconds) / nanosecondsPerMillisecond),
);

const listen = Effect.fn('listen')(function* (
  url: string,
  seconds: number,
): Effect.fn.Return<boolean, never, Gh> {
  const result = yield* listenForEvents(url, seconds);

  if (result.outcome !== 'failed') {
    return true;
  }

  yield* Console.error(
    'fyr: gh event listen failed, so pr wait reads the pull request every ' +
      `${pollIntervalSeconds} seconds: ${result.message}`,
  );

  return false;
});

// The time starts when the command starts, before it asks gh for anything.
const findDeadline = (timeoutMinutes: number | undefined): Effect.Effect<number | undefined> =>
  timeoutMinutes === undefined
    ? Effect.undefined
    : readNow.pipe(Effect.map((now) => now + timeoutMinutes * millisecondsPerMinute));

const findTimeLeft = (deadline: number | undefined): Effect.Effect<number> =>
  deadline === undefined
    ? Effect.succeed(Number.POSITIVE_INFINITY)
    : readNow.pipe(Effect.map((now) => deadline - now));

// The next read is due when the time is up at the latest, so the watcher listens no longer than
// that. gh takes its timeout in whole seconds.
const limitListen = (timeLeft: number): number => {
  const secondsLeft = Math.ceil(timeLeft / millisecondsPerSecond);

  return Math.min(listenTimeoutSeconds, secondsLeft);
};

// Sleeps until the next read is due. It asks for the time left now, because gh may have failed to
// listen late.
const sleepUntilRead = Effect.fn('sleepUntilRead')(function* (
  deadline: number | undefined,
): Effect.fn.Return<void> {
  const timeLeft = yield* findTimeLeft(deadline);
  const sleepMilliseconds = Math.min(pollIntervalSeconds * millisecondsPerSecond, timeLeft);

  if (sleepMilliseconds > 0) {
    yield* Effect.sleep(Duration.millis(sleepMilliseconds));
  }
});

const findStartSnapshot = (
  watch: Watch,
  facts: PullRequestFacts,
): Effect.Effect<Snapshot, SavedStateError | PlatformError, FileSystem.FileSystem> =>
  loadSnapshot(watch.folder, watch.id).pipe(
    Effect.map((saved) => saved ?? takeStartSnapshot(facts)),
  );

// A name can go to another repository during a run, as when the watched one is renamed and a new
// one takes its name. A read then returns the pull request that has the same number there. The
// node ID tells the two apart.
const readWatched = Effect.fn('readWatched')(function* (
  watch: Watch,
): Effect.fn.Return<
  PullRequestFacts,
  GhCommandError | GhResponseError | OtherPullRequestError,
  Gh
> {
  const facts = yield* readWatchedPullRequest(watch.repository, watch.number);

  if (facts.id !== watch.id) {
    return yield* new OtherPullRequestError({
      message:
        `gh now reads ${facts.url} in place of ${watch.url}, so the name of the repository ` +
        'went to another one',
    });
  }

  return facts;
});

const unknownChanges: BaseChanges = { outcome: 'unknown' };

// Asks gh for the files of a move of the base branch before the report, because the report only
// reads them.
const reportWatchedRead = Effect.fn('reportWatchedRead')(function* (
  watch: Watch,
  snapshot: Snapshot,
  facts: PullRequestFacts,
): Effect.fn.Return<ReadReport, GhCommandError, Gh> {
  const move = findComparedBaseMove(snapshot, facts);

  const baseChanges =
    move === undefined
      ? unknownChanges
      : yield* listBaseChanges(watch.repository, move.earlierHead, move.head);

  return reportRead(snapshot, facts, () => baseChanges);
});

const watchPullRequest = Effect.fn('watchPullRequest')(function* (
  watch: Watch,
): Effect.fn.Return<WaitOutcome, WaitError, Gh | FileSystem.FileSystem> {
  let facts = yield* readWatched(watch);
  let snapshot = yield* findStartSnapshot(watch, facts);
  let canListen = true;

  for (;;) {
    const report = yield* reportWatchedRead(watch, snapshot, facts);

    for (const line of report.lines) {
      yield* Console.log(line);
    }

    snapshot = takeNextSnapshot(snapshot, facts);
    yield* saveSnapshot(watch.folder, watch.id, snapshot);

    const outcome = findOutcome(watch.condition, facts, report);

    if (outcome !== undefined) {
      return outcome;
    }

    const timeLeft = yield* findTimeLeft(watch.deadline);

    if (timeLeft <= 0) {
      yield* Console.log('Timed out');

      return 'timed-out';
    }

    const listenSeconds = limitListen(timeLeft);

    canListen = canListen && (yield* listen(facts.url, listenSeconds));

    if (!canListen) {
      yield* sleepUntilRead(watch.deadline);
    }

    facts = yield* readWatched(watch);
  }
});

// Holds the lock of the pull request until the scope closes.
const holdLock = (
  folder: string,
  id: string,
  url: string,
  lockFiles: LockFiles,
): Effect.Effect<void, LockHeldError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => takeLock(folder, id, lockFiles)),
    (lock) =>
      Effect.sync(() => {
        if (lock.outcome === 'taken') {
          lock.release();
        }
      }),
  ).pipe(
    Effect.flatMap((lock) =>
      lock.outcome === 'held'
        ? Effect.fail(
            new LockHeldError({ message: `process ${lock.pid} already waits for ${url}` }),
          )
        : Effect.void,
    ),
  );

// One watcher at a time may wait for a pull request.
export const waitForPullRequest = Effect.fn('waitForPullRequest')(function* (
  request: WaitRequest,
  place: WaitPlace,
): Effect.fn.Return<WaitOutcome, WaitError, Gh | Git | FileSystem.FileSystem> {
  const { condition, timeoutMinutes } = request;
  const deadline = yield* findDeadline(timeoutMinutes);
  const repository = yield* findRepository;
  const number = request.number ?? (yield* findBranchPullRequestOf(repository));

  // The ID names the lock, so this read comes before the lock. Another watcher may report and save
  // until the lock is taken, so the watcher compares and saves only reads from after it.
  const { id, url } = yield* readWatchedPullRequest(repository, number);
  const folder = yield* findStateFolder(place.workingFolder);
  const watch = { repository, number, condition, folder, id, url, deadline };
  const locked = holdLock(folder, id, url, place.lockFiles);

  return yield* Effect.scoped(Effect.andThen(locked, watchPullRequest(watch)));
});
