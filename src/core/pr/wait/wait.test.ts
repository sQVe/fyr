import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Exit, Layer, Result } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestConsole } from 'effect/testing';
import { describe, expect } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { parseFacts } from '../../../../tests/pullRequestFacts.ts';
import {
  baseHead,
  baseTarget,
  checkRun,
  isRepositoryLookup,
  makeBranchResponse,
  makeRepositoryResponse,
  comment,
  connection,
  earlierHead,
  head,
  makePullRequestResponse,
  pullRequestId,
  pullRequestUrl,
  requiredChecksRule,
  review,
  reviewRequest,
  thread,
  threadComment,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import { makeStateFolder, withStateFolder, withTime } from '../../../../tests/waitServices.ts';
import { Git } from '../../git.ts';
import { Lock } from '../../lock.ts';
import { takeSnapshot } from '../events.ts';
import { GhCommandError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { loadSnapshot, saveSnapshot } from './store.ts';
import {
  findStateFolder,
  LockHeldError,
  OtherPullRequestError,
  StateFolderError,
  waitForPullRequest,
} from './wait.ts';
import type { WaitCondition, WaitError, WaitOutcome, WaitRequest } from './wait.ts';

interface LateFailure {
  afterSeconds: number;
  failure: Error;
}

// What `gh event listen` does: it prints an event at once or after a number of seconds, it listens
// for its whole timeout, or it fails, at once or late.
type Listen = 'event' | 'timeout' | Error | number | LateFailure;

// What a test waits for. A test that leaves out the number waits for the one of the fixture.
interface Wanted extends Omit<WaitRequest, 'number'> {
  number?: number | undefined;
}

interface WaitRun {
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

type Recorder = Omit<WaitRun, 'outcome'>;

const lockName = `${pullRequestId}.lock`;
const stateName = `${pullRequestId}.json`;
const renamedUrl = 'https://github.com/sQVe/eld/pull/30';
const movedBaseHead = '8d5d440d6b7802a899220ed134f646d3dbbda777';
const otherUrl = 'https://github.com/sQVe/stomme/pull/30';

// The pull request of the same number in another repository, with a comment of its own.
const otherPullRequest = makePullRequestResponse({
  id: 'PR_kwDOWDyK-M6otHer',
  url: otherUrl,
  comments: { nodes: [comment('comment-1', 'alice')] },
});

const otherPullRequestProblem = new OtherPullRequestError({
  message:
    `gh now reads ${otherUrl} in place of ${pullRequestUrl}, so the name of the repository ` +
    'went to another one',
});

const requiredRun = (name: string, state: string): Record<string, unknown> => {
  const changes = { isRequired: true };

  return state === 'pending'
    ? checkRun(name, 'IN_PROGRESS', null, changes)
    : checkRun(name, 'COMPLETED', state, changes);
};

const checks = (checkState: string, reviewState: string): Record<string, unknown> => ({
  statusCheckRollup: {
    contexts: connection([
      requiredRun('Check', checkState),
      requiredRun('review / OCR review', reviewState),
    ]),
  },
});

const checkOfApp = (appId: number, state: string): Record<string, unknown> => {
  const run = requiredRun('Check', state);

  run.checkSuite = { app: { databaseId: appId } };

  return run;
};

const checkOfTwoApps = (firstState: string, secondState: string): string =>
  makePullRequestResponse({
    statusCheckRollup: {
      contexts: connection([
        checkOfApp(1, firstState),
        checkOfApp(2, secondState),
        requiredRun('review / OCR review', 'pending'),
      ]),
    },
  });

const ready = makePullRequestResponse();
const pending = makePullRequestResponse(checks('pending', 'pending'));
const halfDone = makePullRequestResponse(checks('SUCCESS', 'pending'));
const failed = makePullRequestResponse(checks('FAILURE', 'pending'));

const conflicting = makePullRequestResponse({
  mergeStateStatus: 'DIRTY',
  mergeable: 'CONFLICTING',
});

const withComment = makePullRequestResponse({
  comments: { nodes: [comment('comment-1', 'alice')] },
});

// The pull request after its base branch moved, with `rules` beside the rule that requires checks.
const onMovedBase = (changes: Record<string, unknown> = {}, rules: unknown[] = []): string =>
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
const comparisonOf = (status: string, ...fileNames: string[]): string =>
  JSON.stringify({ status, files: fileNames.map((filename) => ({ filename })) });

const comparison = (...fileNames: string[]): string => comparisonOf('ahead', ...fileNames);

const makeRecorder = (): Recorder => ({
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

const isCompare = (ghArguments: string[]): boolean =>
  ghArguments[0] === 'api' && ghArguments[1] !== 'graphql';

// A gh that answers each read with the next of `reads`, each `gh event listen` with the next of
// `listens` and each compare of two commits with the next of `compares`. A call past the end
// fails, so no test waits forever.
const scriptGh = (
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

const wallStart = Date.parse('2026-12-09T20:00:00Z');

const waitWith = (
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

const wait = (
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

const waitAtMost = (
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
const waitUntil = (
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

const listenTimeouts = (run: WaitRun): number[] =>
  run.ghCalls.filter((ghArguments) => ghArguments[0] === 'event').map(readListenTimeout);

const listenCalls = (run: WaitRun): string[][] =>
  run.ghCalls.filter((ghArguments) => ghArguments[0] === 'event');

const readCount = (run: WaitRun): number =>
  run.ghCalls.filter((ghArguments) => ghArguments[1] === 'graphql').length;

// Waits as `wait` does, with a gh that never reports an event and that answers each compare of
// two base heads with the next of `compares`.
const waitOnBase = (
  folder: string,
  condition: WaitCondition,
  reads: string[],
  compares: (string | Error)[],
): Effect.Effect<WaitRun, WaitError> => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const listens = reads.map(() => 'timeout' as const);

  const runGh = scriptGh(run, [...addressRead, ...reads], listens, compares);

  return waitWith(folder, { condition, limit: { kind: 'none' } }, run, runGh);
};

describe('waitForPullRequest', () => {
  it.effect('returns at once when the pull request is ready, and reports nothing', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [ready]);

      expect(run).toEqual({
        outcome: 'met',
        events: [],
        notices: [],
        sleeps: [],
        ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
        lookups: [expect.arrayContaining(['owner={owner}', 'name={repo}'])],
        elapsed: 0,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('listens for an event of the pull request, then reads it again', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [pending, ready], ['event']);

      expect({ outcome: run.outcome, events: run.events, sleeps: run.sleeps }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
        sleeps: [],
      });

      expect(run.ghCalls.map((ghArguments) => ghArguments[0])).toEqual([
        'api',
        'api',
        'event',
        'api',
      ]);

      expect(listenCalls(run)).toEqual([
        expect.arrayContaining(['listen', '--resource', pullRequestUrl, '--timeout', '60s']),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reads the pull request again after gh listened for the whole timeout', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [pending, pending, ready], ['timeout', 'timeout']);

      expect({ outcome: run.outcome, reads: readCount(run), sleeps: run.sleeps }).toEqual({
        outcome: 'met',
        reads: 4,
        sleeps: [],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports an event that needs nothing and keeps waiting', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(
        folder,
        'ready',
        [pending, halfDone, halfDone, ready],
        ['event', 'event', 'event'],
      );

      expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
        reads: 5,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops with needs action when a required check fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [pending, failed], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Check: failed Check'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops with needs action for a new comment, also when the pull request is ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'any-change', [pending, withComment], ['event']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: [
          'Check: passed Check',
          'Check: passed review / OCR review',
          'Checks: finished',
          'Comment: alice',
        ],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops when the pull request merges, before it looks at what needs action', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const merged = makePullRequestResponse({
        state: 'MERGED',
        comments: { nodes: [comment('comment-1', 'alice')] },
      });

      const run = yield* wait(folder, 'ready', [pending, merged], ['event']);

      expect(run.outcome).toBe('merged');
      expect(run.events).toContain('State: merged');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a pull request that was merged before the first watcher started', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'any-change', [makePullRequestResponse({ state: 'MERGED' })]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'merged',
        events: ['State: merged'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops when the pull request closes without a merge', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const closed = makePullRequestResponse({ state: 'CLOSED' });

      const run = yield* wait(folder, 'ready', [pending, closed], ['event']);

      expect(run.outcome).toBe('closed');
      expect(run.events).toContain('State: closed');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'stops for a closed pull request that an earlier watcher reported, and repeats nothing',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const closed = makePullRequestResponse({ state: 'CLOSED' });
        yield* wait(folder, 'ready', [closed]);

        const run = yield* wait(folder, 'ready', [closed]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'closed',
          events: [],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('waits for green checks only, whatever else keeps the pull request from ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const draft = makePullRequestResponse({ isDraft: true, mergeStateStatus: 'BLOCKED' });

      const run = yield* wait(folder, 'green', [draft]);

      expect(run.outcome).toBe('met');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('does not count a draft as ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const draft = makePullRequestResponse({ isDraft: true });

      const run = yield* wait(folder, 'ready', [draft, ready], ['timeout']);

      expect({ outcome: run.outcome, reads: readCount(run) }).toEqual({ outcome: 'met', reads: 3 });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('waits for the first event of any kind, also when the pull request is ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const moved = makePullRequestResponse({ headRefOid: earlierHead });

      const run = yield* wait(folder, 'any-change', [ready, ready, moved], ['timeout', 'event']);

      expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
        outcome: 'met',
        events: [
          `Head: ${earlierHead}`,
          'Check: passed Check',
          'Check: passed review / OCR review',
          'Checks: finished',
        ],
        reads: 4,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('saves what each read found, so the next watcher does not repeat an old comment', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      yield* wait(folder, 'ready', [pending, withComment], ['event']);

      const facts = parseFacts(withComment);

      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(takeSnapshot(facts));

      const run = yield* wait(folder, 'ready', [withComment]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'met', events: [] });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'stops at the first read for a check that failed before any watcher ran, and names it',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const run = yield* wait(folder, 'ready', [failed]);

        expect(run).toMatchObject({
          outcome: 'needs-action',
          events: ['Check: failed Check'],
          ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops with needs action for a branch that is behind and cannot merge', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const behindAndConflicting = makePullRequestResponse({
        mergeStateStatus: 'BEHIND',
        mergeable: 'CONFLICTING',
      });

      const run = yield* wait(folder, 'ready', [behindAndConflicting, ready], ['timeout']);

      expect(run.outcome).toBe('needs-action');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('names the conflict of a branch that GitHub cannot merge under a clean state', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const cleanAndConflicting = makePullRequestResponse({ mergeable: 'CONFLICTING' });

      const run = yield* wait(folder, 'ready', [cleanAndConflicting]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Mergeable: CONFLICTING'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('names at the first read each app whose check of one name failed', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'FAILURE')]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Check: failed Check', 'Check: failed Check'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'names the failed check of one app beside the check of another app that fails now',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        yield* wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'pending')]);

        const run = yield* wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'FAILURE')]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'needs-action',
          events: ['Check: failed Check', 'Check: failed Check'],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops again after a restart while the check still fails, and names it again', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      yield* wait(folder, 'ready', [pending, failed], ['event']);

      const run = yield* wait(folder, 'ready', [failed]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Check: failed Check'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops for a conflict, also when the condition holds', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* wait(folder, 'green', [conflicting]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Merge state: DIRTY'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops for a branch that is behind while a rule requires an up-to-date branch', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const behind = makePullRequestResponse({
        mergeStateStatus: 'BEHIND',
        baseRef: {
          target: baseTarget,
          branchProtectionRule: null,
          rules: connection([requiredChecksRule('Check', 'review / OCR review'), upToDateRule]),
        },
      });

      const run = yield* wait(folder, 'ready', [behind]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'needs-action',
        events: ['Merge state: BEHIND'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'holds ready for a branch that is behind while no rule requires an up-to-date one',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const behind = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });
        const draft = makePullRequestResponse({ isDraft: true });

        const run = yield* wait(folder, 'ready', [behind, draft], ['timeout']);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move of the base branch that touches a file of the pull request, and keeps waiting',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const reads = [pending, onMovedBase(checks('pending', 'pending')), onMovedBase()];

        const run = yield* waitOnBase(folder, 'ready', reads, [
          comparison('src/cli.ts', 'package.json'),
        ]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [
            'Base: moved, touches 1 files',
            'Check: passed Check',
            'Check: passed review / OCR review',
            'Checks: finished',
          ],
        });

        expect(run.ghCalls.filter(isCompare)).toEqual([
          ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a base branch that lost commits which touch a file of the pull request', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const compares = [comparisonOf('behind'), comparison('src/cli.ts', 'package.json')];

      const run = yield* waitOnBase(folder, 'any-change', [ready, onMovedBase()], compares);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved, touches 1 files'],
      });

      expect(run.ghCalls.filter(isCompare)).toEqual([
        ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
        ['api', `repos/sQVe/fyr/compare/${movedBaseHead}...${baseHead}?per_page=1`],
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move without a count when gh prints a compare that cannot be read, and saves the new base head',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const withoutFiles = JSON.stringify({ status: 'ahead' });

        const run = yield* waitOnBase(folder, 'any-change', [ready, onMovedBase()], [withoutFiles]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: ['Base: moved'],
        });

        expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(movedBaseHead);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move without a count and compares nothing when GitHub has no list of the files of the pull request',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const withoutFiles = makePullRequestResponse({ files: null });

        const run = yield* waitOnBase(
          folder,
          'any-change',
          [withoutFiles, onMovedBase({ files: null })],
          [],
        );

        expect({
          outcome: run.outcome,
          events: run.events,
          compares: run.ghCalls.filter(isCompare),
        }).toEqual({ outcome: 'met', events: ['Base: moved'], compares: [] });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('ends a wait for any change with a move of the base branch', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitOnBase(
        folder,
        'any-change',
        [ready, onMovedBase()],
        [comparison('src/cli.ts')],
      );

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved, touches 1 files'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'keeps waiting after a move of the base branch, also while a rule requires an up-to-date branch',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const rules = [upToDateRule];

        const reads = [
          pending,
          onMovedBase(checks('pending', 'pending'), rules),
          onMovedBase({}, rules),
        ];

        const run = yield* waitOnBase(folder, 'ready', reads, [comparison('src/cli.ts')]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [
            'Base: moved, touches 1 files',
            'Check: passed Check',
            'Check: passed review / OCR review',
            'Checks: finished',
          ],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports at the start a move of the base branch from while no watcher ran', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      yield* wait(folder, 'ready', [ready]);

      const changes = comparison('docs/development.md', 'src/cli.ts');
      const run = yield* waitOnBase(folder, 'green', [onMovedBase()], [changes]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved, touches 2 files'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('saves the base head of a move that touches no file, and compares that move once', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const pendingOnMovedBase = onMovedBase(checks('pending', 'pending'));
      const reads = [pending, pendingOnMovedBase, pendingOnMovedBase, onMovedBase()];

      const run = yield* waitOnBase(folder, 'ready', reads, [comparison('package.json')]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
      });

      expect(run.ghCalls.filter(isCompare)).toHaveLength(1);
      expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(movedBaseHead);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports a move without a count when gh fails the compare, and saves the new base head',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const failure = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });
        const pendingOnMovedBase = onMovedBase(checks('pending', 'pending'));
        const reads = [pending, pendingOnMovedBase, pendingOnMovedBase, onMovedBase()];

        const run = yield* waitOnBase(folder, 'ready', reads, [failure]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'met',
          events: [
            'Base: moved',
            'Check: passed Check',
            'Check: passed review / OCR review',
            'Checks: finished',
          ],
        });

        expect(run.ghCalls.filter(isCompare)).toHaveLength(1);
        expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(movedBaseHead);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('ends a wait for any change with a move whose compare gh fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const failure = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });

      const run = yield* waitOnBase(folder, 'any-change', [ready, onMovedBase()], [failure]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'met',
        events: ['Base: moved'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'passes on a failure to start gh for the compare, and keeps the base head it saved',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const failure = new GhCommandError({
          message: 'gh could not start: spawn gh ENOENT',
          exitStatus: null,
        });

        const reads = [pending, onMovedBase(checks('pending', 'pending'))];

        const stop = yield* Effect.flip(waitOnBase(folder, 'ready', reads, [failure]));

        expect(stop).toEqual(failure);
        expect((yield* loadSnapshot(folder, pullRequestId))?.baseHead).toBe(baseHead);
        expect(readdirSync(folder)).toEqual([stateName]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('says that it timed out when the time passes with nothing to exit for', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitAtMost(folder, 2, [pending, pending, pending], ['timeout', 'timeout']);

      expect({ outcome: run.outcome, events: run.events, elapsed: run.elapsed }).toEqual({
        outcome: 'timed-out',
        events: ['Timed out'],
        elapsed: 120_000,
      });

      expect(listenTimeouts(run)).toEqual([60, 60]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('listens only for the time that is left, in whole seconds', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitAtMost(folder, 1, [pending, pending, pending], [44.5, 'timeout']);

      expect(run.outcome).toBe('timed-out');
      expect(listenTimeouts(run)).toEqual([60, 16]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('sleeps only for the time that is left when gh cannot listen', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const failure = new GhCommandError({
        message: 'unknown command "event" for "gh"',
        exitStatus: 1,
      });

      const run = yield* waitAtMost(folder, 1, [pending, pending, pending, pending], [15, failure]);

      expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
        outcome: 'timed-out',
        sleeps: [30_000, 15_000],
        elapsed: 60_000,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('listens only for the time that is left until the instant of a deadline', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitUntil(
        folder,
        wallStart + 60_000,
        [pending, pending, pending],
        [44.5, 'timeout'],
      );

      expect(run.outcome).toBe('timed-out');
      expect(listenTimeouts(run)).toEqual([60, 16]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('sleeps only for the time that is left until the instant when gh cannot listen', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const failure = new GhCommandError({
        message: 'unknown command "event" for "gh"',
        exitStatus: 1,
      });

      const run = yield* waitUntil(
        folder,
        wallStart + 60_000,
        [pending, pending, pending, pending],
        [15, failure],
      );

      expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
        outcome: 'timed-out',
        sleeps: [30_000, 15_000],
        elapsed: 60_000,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reads once and says that it timed out when the instant of a deadline passed', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitUntil(folder, wallStart - 1000, [pending, pending], []);

      expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
        outcome: 'timed-out',
        events: ['Timed out'],
        reads: 2,
      });

      expect(listenCalls(run)).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('sleeps only for the time that is left after gh fails to listen late', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const failure = new GhCommandError({
        message: 'unknown command "event" for "gh"',
        exitStatus: 1,
      });

      const run = yield* waitAtMost(folder, 1, [pending, pending], [{ afterSeconds: 55, failure }]);

      expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
        outcome: 'timed-out',
        sleeps: [5000],
        elapsed: 60_000,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([60, 61])(
    'does not sleep after gh fails to listen for %s of the 60 seconds that were left',
    (afterSeconds) =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const failure = new GhCommandError({
          message: 'unknown command "event" for "gh"',
          exitStatus: 1,
        });

        const run = yield* waitAtMost(folder, 1, [pending, pending], [{ afterSeconds, failure }]);

        expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
          outcome: 'timed-out',
          sleeps: [],
          elapsed: afterSeconds * 1000,
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'prints what the read at the end of the time finds before it says that it timed out',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const run = yield* waitAtMost(folder, 1, [pending, halfDone], ['timeout']);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'timed-out',
          events: ['Check: passed Check', 'Timed out'],
        });

        const facts = parseFacts(halfDone);

        expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(takeSnapshot(facts));
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    { name: 'holds the condition', last: ready, outcome: 'met' },
    { name: 'needs action', last: failed, outcome: 'needs-action' },
  ])('does not time out when the read at the end of the time $name', ({ last, outcome }) =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const run = yield* waitAtMost(folder, 1, [pending, last], ['timeout']);

      expect(run.outcome).toBe(outcome);
      expect(run.events).not.toContain('Timed out');
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('waits past any time when no timeout is given', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const listens = Array.from({ length: 6 }, () => 'timeout' as const);
      const reads = [...Array.from({ length: 6 }, () => pending), ready];

      const run = yield* wait(folder, 'ready', reads, listens);

      expect({ outcome: run.outcome, elapsed: run.elapsed }).toEqual({
        outcome: 'met',
        elapsed: 360_000,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    { reported: 'MERGED', outcome: 'merged', events: ['State: merged'] },
    { reported: 'CLOSED', outcome: 'closed', events: ['State: closed'] },
  ])(
    'names no problem of a pull request that GitHub reports as $reported',
    ({ reported, outcome, events }) =>
      Effect.gen(function* () {
        const folder = makeStateFolder();

        const ended = makePullRequestResponse({
          ...checks('FAILURE', 'FAILURE'),
          state: reported,
          mergeStateStatus: 'DIRTY',
        });

        const run = yield* wait(folder, 'ready', [ended]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome, events });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports at the start what arrived while no watcher ran', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const earlier = parseFacts(makePullRequestResponse({ headRefOid: earlierHead }));
      yield* saveSnapshot(folder, pullRequestId, takeSnapshot(earlier));

      const run = yield* wait(folder, 'ready', [withComment]);

      expect(run).toMatchObject({
        outcome: 'needs-action',
        events: [
          `Head: ${head}`,
          'Check: passed Check',
          'Check: passed review / OCR review',
          'Checks: finished',
          'Bot review: this-head copilot-pull-request-reviewer',
          'Comment: alice',
        ],
        ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
      });
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, SecureRandom.layerWebCrypto))),
  );

  it.effect(
    'reports the review of a bot once the bot is asked no longer, when the review arrived while the bot was asked',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const bot = 'copilot-pull-request-reviewer';
        const reviewRequests = connection([reviewRequest('Bot', bot)]);
        const asked = makePullRequestResponse({ reviews: connection([]), reviewRequests });
        const reviews = connection([review('Bot', bot, 'COMMENTED', head)]);
        const askedAfterReview = makePullRequestResponse({ reviews, reviewRequests });

        const firstRun = yield* wait(folder, 'ready', [asked, askedAfterReview], ['timeout']);
        const secondRun = yield* wait(folder, 'ready', [ready]);

        expect([firstRun, secondRun]).toMatchObject([
          { outcome: 'needs-action', events: [`Review: COMMENTED ${bot}`] },
          { outcome: 'met', events: [`Bot review: this-head ${bot}`] },
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports no review of a bot for a reply that the bot wrote while it was asked', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const bot = 'copilot-pull-request-reviewer';
      const reviewRequests = connection([reviewRequest('Bot', bot)]);
      const replyReview = { ...review('Bot', bot, 'COMMENTED', head), id: 'review-of-reply' };

      const reviewThreads = connection([
        thread(true, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', bot, 'thread-1', 'review-of-reply'),
        ]),
      ]);

      const replied = { reviews: connection([replyReview]), reviewThreads };
      const asked = makePullRequestResponse({ reviews: connection([]), reviewRequests });
      const askedAfterReply = makePullRequestResponse({ ...replied, reviewRequests });
      const cleared = makePullRequestResponse(replied);

      const firstRun = yield* wait(folder, 'ready', [asked, askedAfterReply], ['timeout']);
      const secondRun = yield* wait(folder, 'ready', [cleared]);

      expect([firstRun, secondRun]).toMatchObject([
        { outcome: 'needs-action', events: [`Reply: ${bot}`] },
        { outcome: 'met', events: [] },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('compares and saves a read from after it took the lock, not the one from before', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const pendingWithComment = makePullRequestResponse({
        ...checks('pending', 'pending'),
        comments: { nodes: [comment('comment-1', 'alice')] },
      });

      const run = makeRecorder();
      const answer = scriptGh(run, [pending, pendingWithComment, ready], ['timeout']);

      // Between the first read of this watcher and its lock, another watcher reports the comment of
      // alice, saves that and stops.
      const runGh: RunGh = (ghArguments) => {
        const isFirstCall = run.ghCalls.length === 0;
        const output = answer(ghArguments);

        if (isFirstCall) {
          const reported = parseFacts(pendingWithComment);

          const saved = { version: 1, ...takeSnapshot(reported) };

          writeFileSync(join(folder, stateName), JSON.stringify(saved));
        }

        return output;
      };

      const wanted: Wanted = { condition: 'ready', limit: { kind: 'none' } };
      const { outcome, events } = yield* waitWith(folder, wanted, run, runGh);

      expect({ outcome, events }).toEqual({
        outcome: 'met',
        events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('keeps its state under the ID of the pull request when the repository is renamed', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const renamedPending = makePullRequestResponse({
        ...checks('pending', 'pending'),
        url: renamedUrl,
      });

      const renamedReady = makePullRequestResponse({ url: renamedUrl });

      const run = yield* wait(
        folder,
        'ready',
        [pending, renamedPending, renamedReady],
        ['timeout', 'timeout'],
      );

      const lastFacts = parseFacts(renamedReady);

      expect(run.outcome).toBe('met');
      expect(readdirSync(folder)).toEqual([stateName]);
      expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(takeSnapshot(lastFacts));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'reports after a rename of the repository what arrived since a watcher from before it',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        yield* wait(folder, 'ready', [ready]);

        const renamed = makePullRequestResponse({
          url: renamedUrl,
          comments: { nodes: [comment('comment-1', 'alice')] },
        });

        const run = yield* wait(folder, 'ready', [renamed]);

        expect({ outcome: run.outcome, events: run.events }).toEqual({
          outcome: 'needs-action',
          events: ['Comment: alice'],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'stops when a later read returns another pull request, and saves and reports nothing of it',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const run = makeRecorder();
        const runGh = scriptGh(run, [pending, pending, otherPullRequest], ['timeout']);
        const wanted: Wanted = { condition: 'ready', limit: { kind: 'none' } };

        const failure = yield* Effect.flip(waitWith(folder, wanted, run, runGh));

        expect(failure).toEqual(otherPullRequestProblem);

        const watchedFacts = parseFacts(pending);

        expect(run.events).toEqual([]);
        expect(readdirSync(folder)).toEqual([stateName]);
        expect(yield* loadSnapshot(folder, pullRequestId)).toEqual(takeSnapshot(watchedFacts));
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops when the first read after the lock returns another pull request', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const run = makeRecorder();
      const runGh = scriptGh(run, [pending, otherPullRequest], []);
      const wanted: Wanted = { condition: 'ready', limit: { kind: 'none' } };

      const failure = yield* Effect.flip(waitWith(folder, wanted, run, runGh));

      expect(failure).toEqual(otherPullRequestProblem);
      expect(run.events).toEqual([]);
      expect(readdirSync(folder)).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'asks gh once which repository it uses, before every other call, and names that one in each of them',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const run = makeRecorder();
        const allCalls: string[][] = [];
        const reads = [makeBranchResponse([30]), pending, pending, onMovedBase()];
        const answer = scriptGh(run, reads, ['timeout'], [comparison('src/cli.ts')]);

        const runGh: RunGh = (ghArguments) => {
          allCalls.push(ghArguments);

          return answer(ghArguments);
        };

        const wanted: Wanted = { number: undefined, condition: 'ready', limit: { kind: 'none' } };
        const { outcome } = yield* waitWith(folder, wanted, run, runGh);
        const laterCalls = allCalls.slice(1);
        const queries = laterCalls.filter((ghArguments) => ghArguments[1] === 'graphql');
        const namedRepositories = queries.map((ghArguments) => ghArguments.slice(2, 6));

        const leftToGh = laterCalls
          .flat()
          .filter((argument) => /\{(?:owner|repo)\}/u.test(argument));

        expect(outcome).toBe('met');
        expect(run.lookups).toEqual([allCalls[0]]);
        expect(leftToGh).toEqual([]);

        expect(namedRepositories).toEqual([
          ['-f', 'owner=sQVe', '-f', 'name=fyr'],
          ['-f', 'owner=sQVe', '-f', 'name=fyr'],
          ['-f', 'owner=sQVe', '-f', 'name=fyr'],
          ['-f', 'owner=sQVe', '-f', 'name=fyr'],
        ]);

        expect(laterCalls.filter(isCompare)).toEqual([
          ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'refuses after a rename of the repository while a watcher from before it holds the lock',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const renamed = makePullRequestResponse({ url: renamedUrl });
        writeFileSync(join(folder, lockName), String(process.pid));

        const failure = yield* Effect.flip(wait(folder, 'ready', [renamed]));

        expect(failure).toEqual(
          new LockHeldError({ message: `process ${process.pid} already waits for ${renamedUrl}` }),
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    'refuses while another watcher holds the lock of the pull request, and changes nothing',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        writeFileSync(join(folder, lockName), String(process.pid));

        const calls: string[][] = [];
        const run = makeRecorder();
        const wanted: Wanted = { condition: 'ready', limit: { kind: 'none' } };

        const runGh: RunGh = (ghArguments) => {
          if (isRepositoryLookup(ghArguments)) {
            return makeRepositoryResponse();
          }

          calls.push(ghArguments);

          return makePullRequestResponse({ state: 'MERGED' });
        };

        const failure = yield* Effect.flip(waitWith(folder, wanted, run, runGh));

        expect(failure).toEqual(
          new LockHeldError({
            message: `process ${process.pid} already waits for ${pullRequestUrl}`,
          }),
        );

        expect({
          reads: calls.length,
          lines: [...run.events, ...run.notices],
          sleeps: run.sleeps,
          files: readdirSync(folder),
        }).toEqual({
          reads: 1,
          lines: [],
          sleeps: [],
          files: [lockName],
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('gives the lock back when it stops', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      yield* wait(folder, 'ready', [ready]);

      expect(readdirSync(folder)).toEqual([stateName]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('passes on a failure of gh and gives the lock back', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const lockFile = join(folder, lockName);
      const remainingReads = [pending, pending];
      let isLockedAtFailure = false;

      const failure = new GhCommandError({
        message: 'gh: Bad credentials (HTTP 401)',
        exitStatus: 1,
      });

      // Answers the read for the address and the first read under the lock, and fails the read
      // after the first event.
      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        if (ghArguments[0] === 'event') {
          return 'event';
        }

        const answer = remainingReads.shift();

        if (answer === undefined) {
          isLockedAtFailure = existsSync(lockFile);

          throw failure;
        }

        return answer;
      };

      const wanted: Wanted = { condition: 'ready', limit: { kind: 'none' } };
      const stop = yield* Effect.flip(waitWith(folder, wanted, makeRecorder(), runGh));

      expect({ stop, isLockedAtFailure, isLockedAfter: existsSync(lockFile) }).toEqual({
        stop: failure,
        isLockedAtFailure: true,
        isLockedAfter: false,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('dies on a bug of gh under the lock and gives the lock back', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const lockFile = join(folder, lockName);
      const remainingReads = [pending, pending];
      const bug = new TypeError('the gh read broke');
      let isLockedAtFailure = false;

      // Answers the read for the address and the first read under the lock, and throws on the read
      // after the first event.
      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        if (ghArguments[0] === 'event') {
          return 'event';
        }

        const answer = remainingReads.shift();

        if (answer === undefined) {
          isLockedAtFailure = existsSync(lockFile);

          throw bug;
        }

        return answer;
      };

      const wanted: Wanted = { condition: 'ready', limit: { kind: 'none' } };
      const exit = yield* Effect.exit(waitWith(folder, wanted, makeRecorder(), runGh));

      expect({
        defect: Exit.findDefect(exit),
        isLockedAtFailure,
        isLockedAfter: existsSync(lockFile),
      }).toEqual({ defect: Result.succeed(bug), isLockedAtFailure: true, isLockedAfter: false });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reads on an interval once gh cannot listen, and says so once', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const failure = new GhCommandError({
        message: 'unknown command "event" for "gh"',
        exitStatus: 1,
      });

      const run = yield* wait(folder, 'ready', [pending, pending, pending, ready], [failure]);

      expect({ outcome: run.outcome, sleeps: run.sleeps, notices: run.notices }).toEqual({
        outcome: 'met',
        sleeps: [30_000, 30_000, 30_000],
        notices: [
          'fyr: gh event listen failed, so pr wait reads the pull request every 30 seconds: ' +
            'unknown command "event" for "gh"',
        ],
      });

      expect(listenCalls(run)).toHaveLength(1);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('stops on a bug while it listens, instead of reading on an interval', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const bug = new TypeError('the listen step broke');

      const exit = yield* Effect.exit(wait(folder, 'ready', [pending, pending, ready], [bug]));

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

// Git sets these while a hook runs, and they would point git at the repository of the hook.
// Git runs with the variables of the process and these on top, so each of them is unset here.
const otherVariables = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'));
const gitVariables = Object.keys(process.env).filter((name) => name.startsWith('GIT_'));
const gitEnvironment = Object.fromEntries(otherVariables);
const unsetGitVariables = Object.fromEntries(gitVariables.map((name) => [name, undefined]));

const runGit = (folder: string, gitArguments: string[]): void => {
  const identity = ['-c', 'user.name=fyr', '-c', 'user.email=fyr@example.com'];

  const result = spawnSync('git', [...identity, ...gitArguments], {
    cwd: folder,
    encoding: 'utf8',
    env: gitEnvironment,
  });

  if (result.status !== 0) {
    throw new Error(`git ${gitArguments.join(' ')} failed: ${result.stderr}`);
  }
};

// Runs `effect` with a git that runs in `folder` with `environment`, as if fyr ran there.
const withGitIn =
  (folder: string, environment: NodeJS.ProcessEnv) =>
  <Value, Failure>(effect: Effect.Effect<Value, Failure, Git>): Effect.Effect<Value, Failure> =>
    Effect.gen(function* () {
      const git = yield* Git;

      const gitInFolder = {
        run: (gitArguments: readonly string[]) =>
          git.run(['-C', folder, ...gitArguments], environment),
      };

      return yield* effect.pipe(Effect.provideService(Git, gitInFolder));
    }).pipe(Effect.provide(Git.layer));

// A folder whose only program is a `git` that runs `script` with `/bin/sh`.
const makeGitScript = (script: string): string => {
  const folder = makeTemporaryFolder('fyr-wait-git-script-');

  writeFileSync(join(folder, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });

  return folder;
};

describe('findStateFolder', () => {
  it.effect('names a folder inside the git folder of the repository', () =>
    Effect.gen(function* () {
      const repository = makeTemporaryFolder('fyr-wait-repository-');
      runGit(repository, ['init', '--quiet']);
      mkdirSync(join(repository, 'src'));

      const folder = yield* findStateFolder.pipe(
        withGitIn(join(repository, 'src'), unsetGitVariables),
      );

      expect(folder).toBe(join(repository, '.git/fyr/pr-wait'));
    }),
  );

  it.effect('names the same folder from a second worktree of the repository', () =>
    Effect.gen(function* () {
      const repository = makeTemporaryFolder('fyr-wait-repository-');
      const worktree = join(makeTemporaryFolder('fyr-wait-worktree-'), 'feature');
      runGit(repository, ['init', '--quiet']);
      runGit(repository, ['commit', '--quiet', '--allow-empty', '--no-verify', '-m', 'Start']);
      runGit(repository, ['worktree', 'add', '--quiet', worktree]);

      const folder = yield* findStateFolder.pipe(withGitIn(worktree, unsetGitVariables));

      expect(folder).toBe(join(repository, '.git/fyr/pr-wait'));
    }),
  );

  it.effect('keeps a space at the end and a line feed inside the name of the git folder', () =>
    Effect.gen(function* () {
      const repository = makeTemporaryFolder('fyr-wait-repository-');
      const gitFolder = join(makeTemporaryFolder('fyr-wait-git-'), 'git\nfolder ');
      runGit(repository, ['init', '--quiet', '--separate-git-dir', gitFolder]);

      const folder = yield* findStateFolder.pipe(withGitIn(repository, unsetGitVariables));

      expect(folder).toBe(join(gitFolder, 'fyr/pr-wait'));
    }),
  );

  it.effect('fails with the message of git outside a repository', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-no-repository-');
      const environment = { ...unsetGitVariables, GIT_CEILING_DIRECTORIES: folder };
      const failure = yield* Effect.flip(findStateFolder.pipe(withGitIn(folder, environment)));

      expect(failure).toBeInstanceOf(StateFolderError);

      expect(failure.message).toMatch(
        /^git could not find the repository: fatal: not a git repository/u,
      );
    }),
  );

  it.effect('says how git exited when git finds no repository and prints nothing', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-silent-git-');
      const gitFolder = makeGitScript('exit 128');

      const failure = yield* Effect.flip(
        findStateFolder.pipe(withGitIn(folder, { PATH: gitFolder })),
      );

      expect(failure).toEqual(
        new StateFolderError({
          message: 'git could not find the repository: git exited with status 128',
        }),
      );
    }),
  );

  it.effect('names the signal that ended git when git printed nothing', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-ended-git-');
      const gitFolder = makeGitScript('kill -TERM $$');

      const failure = yield* Effect.flip(
        findStateFolder.pipe(withGitIn(folder, { PATH: gitFolder })),
      );

      expect(failure).toEqual(new StateFolderError({ message: 'git was ended by signal SIGTERM' }));
    }),
  );

  it.effect('fails with the spawn error when git is not installed', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-no-git-');

      const failure = yield* Effect.flip(findStateFolder.pipe(withGitIn(folder, { PATH: folder })));

      expect(failure).toEqual(
        new StateFolderError({ message: 'git could not start: spawnSync git ENOENT' }),
      );
    }),
  );
});
