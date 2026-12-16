import { Clock, Console, Duration, Effect, Schema } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';
import type { PlatformError } from 'effect/PlatformError';

import { findStateFolder as findGitStateFolder } from '../../git.ts';
import type { Git, GitCommandError } from '../../git.ts';
import { holdLock } from '../../lock.ts';
import type { Lock } from '../../lock.ts';
import {
  findBaseMoveToCompare,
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
import { describeStatus, hasOnlySkippedChecks, isGreen } from '../status.ts';
import { loadSnapshot, saveSnapshot } from './store.ts';
import type { SavedStateError } from './store.ts';

export type WaitCondition = 'ready' | 'green' | 'any-change';

export type WaitOutcome = 'met' | 'merged' | 'closed' | 'needs-action' | 'timed-out';

// When the watcher stops waiting: never, a number of minutes after it starts, or at an instant in
// milliseconds since the Unix epoch.
export type WaitLimit =
  | { kind: 'none' }
  | { kind: 'timeout'; minutes: number }
  | { kind: 'deadline'; instant: number };

export interface WaitRequest {
  number: number | undefined;
  condition: WaitCondition;
  limit: WaitLimit;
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

// The milliseconds at which the wait ends, on the clock that measures the limit. A timeout runs on
// the monotonic clock, so a change of the wall clock does not move it. An instant is on the wall
// clock, which also counts the time that the machine slept and the monotonic clock does not.
interface Deadline {
  clock: 'monotonic' | 'wall';
  at: number;
}

interface Watch {
  repository: Repository;
  number: number;
  condition: WaitCondition;
  folder: string;
  // The node ID of the pull request, which names its lock and its saved state.
  id: string;
  url: string;
  deadline: Deadline | undefined;
}

// git found no repository for the folder that fyr runs in, or could not run.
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
export const findStateFolder: Effect.Effect<string, StateFolderError, Git> = findGitStateFolder(
  'pr-wait',
).pipe(Effect.mapError(toStateFolderError));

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

const readClock = (clock: Deadline['clock']): Effect.Effect<number> =>
  clock === 'wall' ? Clock.currentTimeMillis : readNow;

// The time of a timeout starts when the command starts, before it asks gh for anything.
const findDeadline = (limit: WaitLimit): Effect.Effect<Deadline | undefined> => {
  if (limit.kind === 'none') {
    return Effect.undefined;
  }

  if (limit.kind === 'deadline') {
    return Effect.succeed({ clock: 'wall', at: limit.instant });
  }

  return readNow.pipe(
    Effect.map((now) => ({ clock: 'monotonic', at: now + limit.minutes * millisecondsPerMinute })),
  );
};

const findTimeLeft = (deadline: Deadline | undefined): Effect.Effect<number> =>
  deadline === undefined
    ? Effect.succeed(Number.POSITIVE_INFINITY)
    : readClock(deadline.clock).pipe(Effect.map((now) => deadline.at - now));

// The next read is due when the time is up at the latest, so the watcher listens no longer than
// that. gh takes its timeout in whole seconds.
const limitListen = (timeLeft: number): number => {
  const secondsLeft = Math.ceil(timeLeft / millisecondsPerSecond);

  return Math.min(listenTimeoutSeconds, secondsLeft);
};

// Sleeps until the next read is due. It asks for the time left now, because gh may have failed to
// listen late.
const sleepUntilRead = Effect.fn('sleepUntilRead')(function* (
  deadline: Deadline | undefined,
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

const reportWatchedRead = Effect.fn('reportWatchedRead')(function* (
  watch: Watch,
  snapshot: Snapshot,
  facts: PullRequestFacts,
): Effect.fn.Return<ReadReport, GhCommandError, Gh> {
  const move = findBaseMoveToCompare(snapshot, facts);

  const baseChanges: BaseChanges =
    move === undefined
      ? { outcome: 'unknown' }
      : yield* listBaseChanges(watch.repository, move.earlierHead, move.head);

  return reportRead(snapshot, facts, baseChanges);
});

const reportSkippedChecks = (facts: PullRequestFacts): Effect.Effect<void> =>
  hasOnlySkippedChecks(facts) ? Console.log('Checks: none passed') : Effect.void;

const watchPullRequest = Effect.fn('watchPullRequest')(function* (
  watch: Watch,
): Effect.fn.Return<
  WaitOutcome,
  WaitError,
  Gh | FileSystem.FileSystem | SecureRandom.SecureRandom
> {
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

    if (outcome === 'met') {
      yield* reportSkippedChecks(facts);
    }

    if (outcome !== undefined) {
      return outcome;
    }

    const timeLeft = yield* findTimeLeft(watch.deadline);

    if (timeLeft <= 0) {
      yield* reportSkippedChecks(facts);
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

// One watcher at a time may wait for a pull request.
export const waitForPullRequest = Effect.fn('waitForPullRequest')(function* (
  request: WaitRequest,
): Effect.fn.Return<
  WaitOutcome,
  WaitError,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> {
  const { condition, limit } = request;
  const deadline = yield* findDeadline(limit);
  const repository = yield* findRepository;
  const number = request.number ?? (yield* findBranchPullRequestOf(repository));

  // The ID names the lock, so this read comes before the lock. Another watcher may report and save
  // until the lock is taken, so the watcher compares and saves only reads from after it.
  const { id, url } = yield* readWatchedPullRequest(repository, number);
  const folder = yield* findStateFolder;
  const watch = { repository, number, condition, folder, id, url, deadline };

  const locked = holdLock(
    folder,
    id,
    (holder) => new LockHeldError({ message: `process ${holder} already waits for ${url}` }),
  );

  return yield* Effect.scoped(Effect.andThen(locked, watchPullRequest(watch)));
});
