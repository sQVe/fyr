import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { describe, expect } from 'vitest';

import { refuseGh, refuseGit } from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import { withGit } from '../../../tests/gitService.ts';
import { withTime } from '../../../tests/waitServices.ts';
import { GhCommandError } from '../pr/gh/gh.ts';
import { sendWrites } from './send.ts';
import type { WriteSender } from './send.ts';

// How the call of one write ends, and whether a failed one took effect.
type Behavior = 'lands' | 'fails' | 'lands, then fails';

interface FakeWrite {
  name: string;
  behavior: Behavior;
}

const lostAnswer = new GhCommandError({ message: 'gh: HTTP 502', exitStatus: 1 });

// Writes on targets that hold what was written to them. `calls` records each send in its order.
const makeTargets = () => {
  const written = new Set<string>();
  const calls: string[] = [];

  const findSender = ({ name, behavior }: FakeWrite): WriteSender => {
    const readTarget = Effect.sync(() => (written.has(name) ? 'already' : 'planned'));

    const send = Effect.suspend(() => {
      calls.push(name);

      if (behavior !== 'fails') {
        written.add(name);
      }

      return behavior === 'lands' ? Effect.void : Effect.fail(lostAnswer);
    });

    return { recheck: readTarget, readTarget, send, isUnsafeToRepeat: false };
  };

  return { calls, findSender };
};

const send = (writes: FakeWrite[], findSender: (write: FakeWrite) => WriteSender) =>
  sendWrites(writes, findSender).pipe(
    withGh(refuseGh),
    withGit(refuseGit),
    withTime({ now: () => 0, sleep: () => undefined }),
    Effect.provide(NodeFileSystem.layer),
  );

const behaviorList = Schema.Array(Schema.Literals(['lands', 'fails', 'lands, then fails']));

const first: FakeWrite = { name: 'first', behavior: 'lands' };
const failing: FakeWrite = { name: 'second', behavior: 'fails' };
const landing: FakeWrite = { name: 'second', behavior: 'lands, then fails' };
const last: FakeWrite = { name: 'third', behavior: 'lands' };

describe('sendWrites', () => {
  it.effect('stops at the first failed write and sends no later one', () =>
    Effect.gen(function* () {
      const { calls, findSender } = makeTargets();

      const result = yield* send([first, failing, last], findSender);

      expect(result).toEqual({
        outcome: 'halted',
        reports: [
          { write: first, outcome: 'landed' },
          { write: failing, outcome: 'not sent' },
          { write: last, outcome: 'not sent' },
        ],
        reason: 'gh: HTTP 502',
        stop: 'failed-call',
      });

      expect(calls).toEqual(['first', 'second']);
    }),
  );

  it.effect('settles a failed write as landed when its target shows it, and sends no more', () =>
    Effect.gen(function* () {
      const { calls, findSender } = makeTargets();

      const result = yield* send([first, landing, last], findSender);

      expect(result).toEqual({
        outcome: 'halted',
        reports: [
          { write: first, outcome: 'landed' },
          { write: landing, outcome: 'landed' },
          { write: last, outcome: 'not sent' },
        ],
        reason: 'gh: HTTP 502',
        stop: 'failed-call',
      });

      expect(calls).toEqual(['first', 'second']);
    }),
  );

  it.effect('leaves a failed write unknown when its target changed in another way', () =>
    Effect.gen(function* () {
      const { findSender } = makeTargets();
      const moved = Effect.succeed({ kind: 'drift', text: 'the target moved' } as const);

      const result = yield* send([failing], (write) => ({
        ...findSender(write),
        readTarget: moved,
      }));

      expect(result).toMatchObject({ reports: [{ outcome: 'unknown' }], stop: 'unknown' });
    }),
  );

  it.effect('passes on a failed read before the first write call, and sends nothing', () =>
    Effect.gen(function* () {
      const { calls, findSender } = makeTargets();
      const inPlace = Effect.succeed('already' as const);
      const lostRead = Effect.fail(lostAnswer);

      const failure = yield* send([first, last], (write) => ({
        ...findSender(write),
        recheck: write === first ? inPlace : lostRead,
      })).pipe(Effect.flip);

      expect(failure).toBe(lostAnswer);
      expect(calls).toEqual([]);
    }),
  );

  it.effect.prop(
    'reports every write in order and calls none after the first call that fails',
    [behaviorList],
    ([behaviors]) =>
      Effect.gen(function* () {
        const { calls, findSender } = makeTargets();
        const writes = behaviors.map((behavior, index) => ({ name: String(index), behavior }));
        const firstFailure = behaviors.findIndex((behavior) => behavior !== 'lands');
        const sentCount = firstFailure === -1 ? behaviors.length : firstFailure + 1;

        const result = yield* send(writes, findSender);

        const expectedCalls = writes.slice(0, sentCount).map(({ name }) => name);

        expect(calls).toEqual(expectedCalls);
        expect(result.reports.map(({ write }) => write)).toEqual(writes);
      }),
  );
});
