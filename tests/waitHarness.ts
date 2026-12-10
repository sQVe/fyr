import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, Layer } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestConsole } from 'effect/testing';

import { Lock } from '../src/core/lock.ts';
import { GhCommandError } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { OtherPullRequestError, waitForPullRequest } from '../src/core/pr/wait/wait.ts';
import type {
  WaitCondition,
  WaitError,
  WaitOutcome,
  WaitRequest,
} from '../src/core/pr/wait/wait.ts';
import { withGh } from './ghService.ts';
import {
  checkRun,
  comment,
  connection,
  isRepositoryLookup,
  makePullRequestResponse,
  makeRepositoryResponse,
  pullRequestId,
  pullRequestUrl,
  requiredChecksRule,
} from './pullRequestResponse.ts';
import { withStateFolder, withTime } from './waitServices.ts';

interface LateFailure {
  afterSeconds: number;
  failure: Error;
}

// What `gh event listen` does: it prints an event at once or after a number of seconds, it listens
// for its whole timeout, or it fails, at once or late.
export type Listen = 'event' | 'timeout' | Error | number | LateFailure;

// What a test waits for. A test that leaves out the number waits for the one of the fixture.
export interface Wanted extends Omit<WaitRequest, 'number'> {
  number?: number | undefined;
}

export interface WaitRun {
  outcome: WaitOutcome;
  events: string[];
  notices: string[];
  sleeps: number[];
  // Each call of gh but the ones that ask which repository gh uses, which `lookups` holds.
  ghCalls: string[][];
  lookups: string[][];
  // The milliseconds that passed on the clock of the test, which moves only while gh listens and
  // while the watcher sleeps.
  elapsed: number;
}

export type Recorder = Omit<WaitRun, 'outcome'>;

export const lockName = `${pullRequestId}.lock`;
export const stateName = `${pullRequestId}.json`;
export const renamedUrl = 'https://github.com/sQVe/eld/pull/30';
export const movedBaseHead = '8d5d440d6b7802a899220ed134f646d3dbbda777';
const otherUrl = 'https://github.com/sQVe/stomme/pull/30';

// The pull request of the same number in another repository, with a comment of its own.
export const otherPullRequest = makePullRequestResponse({
  id: 'PR_kwDOWDyK-M6otHer',
  url: otherUrl,
  comments: { nodes: [comment('comment-1', 'alice')] },
});

export const otherPullRequestProblem = new OtherPullRequestError({
  message:
    `gh now reads ${otherUrl} in place of ${pullRequestUrl}, so the name of the repository ` +
    'went to another one',
});

export const requiredRun = (name: string, state: string): Record<string, unknown> => {
  const changes = { isRequired: true };

  return state === 'pending'
    ? checkRun(name, 'IN_PROGRESS', null, changes)
    : checkRun(name, 'COMPLETED', state, changes);
};

export const checks = (checkState: string, reviewState: string): Record<string, unknown> => ({
  statusCheckRollup: {
    contexts: connection([
      requiredRun('Check', checkState),
      requiredRun('review / OCR review', reviewState),
    ]),
  },
});

export const ready = makePullRequestResponse();
export const pending = makePullRequestResponse(checks('pending', 'pending'));
export const halfDone = makePullRequestResponse(checks('SUCCESS', 'pending'));
export const failed = makePullRequestResponse(checks('FAILURE', 'pending'));

// The pull request after its base branch moved, with `rules` beside the rule that requires checks.
export const onMovedBase = (changes: Record<string, unknown> = {}, rules: unknown[] = []): string =>
  makePullRequestResponse({
    ...changes,
    baseRef: {
      target: { oid: movedBaseHead },
      branchProtectionRule: null,
      rules: connection([requiredChecksRule('Check', 'review / OCR review'), ...rules]),
    },
  });

// What gh prints for a compare of two commits, when the second is `status` of the first and the
// commits up to it change `fileNames`.
export const comparisonOf = (status: string, ...fileNames: string[]): string =>
  JSON.stringify({ status, files: fileNames.map((filename) => ({ filename })) });

export const comparison = (...fileNames: string[]): string => comparisonOf('ahead', ...fileNames);

export const makeRecorder = (): Recorder => ({
  events: [],
  notices: [],
  sleeps: [],
  ghCalls: [],
  lookups: [],
  elapsed: 0,
});

const readListenTimeout = (ghArguments: string[]): number => {
  const timeout = ghArguments[ghArguments.indexOf('--timeout') + 1] ?? '';

  return Number.parseInt(timeout, 10);
};

export const isCompare = (ghArguments: string[]): boolean =>
  ghArguments[0] === 'api' && ghArguments[1] !== 'graphql';

// A gh that answers each read with the next of `reads`, each `gh event listen` with the next of
// `listens` and each compare of two commits with the next of `compares`. A call past the end
// fails, so no test waits forever.
export const scriptGh = (
  run: Recorder,
  reads: string[],
  listens: Listen[],
  compares: (string | Error)[] = [],
): RunGh => {
  const remainingReads = [...reads];
  const remainingListens = [...listens];
  const remainingCompares = [...compares];

  const takeAnswer = (ghArguments: string[]): string | Error | number | LateFailure | undefined => {
    if (ghArguments[0] === 'event') {
      return remainingListens.shift();
    }

    return isCompare(ghArguments) ? remainingCompares.shift() : remainingReads.shift();
  };

  return (ghArguments) => {
    if (isRepositoryLookup(ghArguments)) {
      run.lookups.push(ghArguments);

      return makeRepositoryResponse();
    }

    run.ghCalls.push(ghArguments);

    const answer = takeAnswer(ghArguments);

    if (answer === undefined) {
      const command = ghArguments.slice(0, 2).join(' ');

      throw new Error(`the test has no answer for gh ${command}`);
    }

    if (answer === 'timeout') {
      run.elapsed += readListenTimeout(ghArguments) * 1000;

      throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
    }

    if (answer instanceof Error) {
      throw answer;
    }

    if (typeof answer === 'number') {
      run.elapsed += answer * 1000;

      return 'event';
    }

    if (typeof answer === 'object') {
      run.elapsed += answer.afterSeconds * 1000;

      throw answer.failure;
    }

    return answer;
  };
};

// Copies what the watcher wrote on the console into `run`, also when it stops on a failure.
const recordLines = (run: Recorder): Effect.Effect<void> =>
  Effect.gen(function* () {
    const logLines = yield* TestConsole.logLines;
    const errorLines = yield* TestConsole.errorLines;

    run.events.push(...logLines.map(String));
    run.notices.push(...errorLines.map(String));
  });

export const wallStart = Date.parse('2026-12-09T20:00:00Z');

export const waitWith = (
  folder: string,
  wanted: Wanted,
  run: Recorder,
  runGh: RunGh,
): Effect.Effect<WaitRun, WaitError> => {
  const time = {
    now: () => run.elapsed,
    sleep: (milliseconds: number) => {
      run.sleeps.push(milliseconds);
      run.elapsed += milliseconds;
    },
    wall: () => wallStart + run.elapsed,
  };

  return waitForPullRequest({ number: 30, ...wanted }).pipe(
    Effect.ensuring(recordLines(run)),
    Effect.map((outcome) => ({ outcome, ...run })),
    withGh(runGh),
    withTime(time),
    withStateFolder(folder),
    Effect.provide(
      Layer.provideMerge(
        Lock.layer,
        Layer.mergeAll(
          NodeFileSystem.layer,
          SecureRandom.layerWebCrypto,
          Layer.fresh(TestConsole.layer),
        ),
      ),
    ),
  );
};

export const wait = (
  folder: string,
  condition: WaitCondition,
  reads: string[],
  listens: Listen[] = [],
): Effect.Effect<WaitRun, WaitError> => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const runGh = scriptGh(run, [...addressRead, ...reads], listens);

  return waitWith(folder, { condition, limit: { kind: 'none' } }, run, runGh);
};

export const waitAtMost = (
  folder: string,
  timeoutMinutes: number,
  reads: string[],
  listens: Listen[],
): Effect.Effect<WaitRun, WaitError> => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const runGh = scriptGh(run, [...addressRead, ...reads], listens);

  return waitWith(
    folder,
    { condition: 'ready', limit: { kind: 'timeout', minutes: timeoutMinutes } },
    run,
    runGh,
  );
};

// Waits as `waitAtMost` does, until `instant` on the wall clock. The wall clock starts at
// `wallStart` and moves with the monotonic clock, which starts at 0.
export const waitUntil = (
  folder: string,
  instant: number,
  reads: string[],
  listens: Listen[],
): Effect.Effect<WaitRun, WaitError> => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const runGh = scriptGh(run, [...addressRead, ...reads], listens);

  return waitWith(folder, { condition: 'ready', limit: { kind: 'deadline', instant } }, run, runGh);
};

export const listenTimeouts = (run: WaitRun): number[] =>
  run.ghCalls.filter((ghArguments) => ghArguments[0] === 'event').map(readListenTimeout);

export const listenCalls = (run: WaitRun): string[][] =>
  run.ghCalls.filter((ghArguments) => ghArguments[0] === 'event');

export const readCount = (run: WaitRun): number =>
  run.ghCalls.filter((ghArguments) => ghArguments[1] === 'graphql').length;
