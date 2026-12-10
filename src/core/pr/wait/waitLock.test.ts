import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Exit, Result } from 'effect';
import { describe, expect } from 'vitest';

import { parseFacts } from '../../../../tests/pullRequestFacts.ts';
import {
  baseHead,
  comment,
  isRepositoryLookup,
  makeBranchResponse,
  makePullRequestResponse,
  makeRepositoryResponse,
  pullRequestId,
  pullRequestUrl,
} from '../../../../tests/pullRequestResponse.ts';
import {
  checks,
  comparison,
  isCompare,
  listenCalls,
  lockName,
  makeRecorder,
  movedBaseHead,
  onMovedBase,
  otherPullRequest,
  otherPullRequestProblem,
  pending,
  ready,
  renamedUrl,
  scriptGh,
  stateName,
  wait,
  waitWith,
} from '../../../../tests/waitHarness.ts';
import type { Wanted } from '../../../../tests/waitHarness.ts';
import { makeStateFolder } from '../../../../tests/waitServices.ts';
import { takeSnapshot } from '../events.ts';
import { GhCommandError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { loadSnapshot } from './store.ts';
import { LockHeldError } from './wait.ts';

describe('waitForPullRequest locks and failures', () => {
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
