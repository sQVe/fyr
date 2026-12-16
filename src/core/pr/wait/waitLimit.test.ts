import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { parseFacts } from '../../../../tests/pullRequestFacts.ts';
import { makePullRequestResponse, pullRequestId } from '../../../../tests/pullRequestResponse.ts';
import {
  checks,
  failed,
  halfDone,
  listenCalls,
  listenTimeouts,
  pending,
  readCount,
  ready,
  wait,
  waitAtMost,
  waitUntil,
  wallStart,
} from '../../../../tests/waitHarness.ts';
import { makeStateFolder } from '../../../../tests/waitServices.ts';
import { takeSnapshot } from '../events.ts';
import { GhCommandError } from '../gh/gh.ts';
import { loadSnapshot } from './store.ts';

describe('waitForPullRequest limits', () => {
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

  it.effect('says that no check passed when a draft with skipped checks runs out of time', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const skippedDraft = makePullRequestResponse({
        ...checks('SKIPPED', 'NEUTRAL'),
        isDraft: true,
      });

      const reads = [skippedDraft, skippedDraft, skippedDraft];
      const run = yield* waitAtMost(folder, 2, reads, ['timeout', 'timeout']);

      expect({ outcome: run.outcome, events: run.events }).toEqual({
        outcome: 'timed-out',
        events: ['Checks: none passed', 'Timed out'],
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
});
