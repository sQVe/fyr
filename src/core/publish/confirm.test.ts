import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { withTime } from '../../../tests/waitServices.ts';
import { readBack } from './confirm.ts';

type Read = Effect.Effect<string | undefined, { readonly message: string }>;

const shown: Read = Effect.undefined;
const missing = (reason: string): Read => Effect.succeed(reason);

// Runs `reads` in order, one after each pause, and records the pauses in seconds.
const readInOrder = (reads: Read[]) => {
  const pauses: number[] = [];
  let index = 0;

  const read = Effect.suspend(() => {
    const next = reads[index] ?? Effect.die(new Error('the test has no more reads'));

    index += 1;

    return next;
  });

  const run = readBack(read).pipe(
    withTime({
      now: () => 0,
      sleep: (milliseconds) => {
        pauses.push(milliseconds / 1000);
      },
    }),
  );

  return Effect.map(run, (reason) => ({ reason, pauses }));
};

describe('readBack', () => {
  it.effect('stops at the first read that shows the write', () =>
    Effect.gen(function* () {
      const result = yield* readInOrder([missing('not yet'), shown]);

      expect(result).toEqual({ reason: undefined, pauses: [1, 2] });
    }),
  );

  it.effect('gives the reason of the last read after four longer and longer pauses', () =>
    Effect.gen(function* () {
      const reads = ['first', 'second', 'third', 'last'].map(missing);
      const result = yield* readInOrder(reads);

      expect(result).toEqual({ reason: 'last', pauses: [1, 2, 4, 8] });
    }),
  );

  it.effect.each<[string, Read]>([
    ['fails', Effect.fail({ message: 'rate limit' })],
    ['dies', Effect.die(new Error('rate limit'))],
  ])('reads again after a read that %s', ([_name, broken]) =>
    Effect.gen(function* () {
      const passed = yield* readInOrder([broken, shown]);
      const stayed = yield* readInOrder([broken, broken, broken, broken]);

      expect(passed).toEqual({ reason: undefined, pauses: [1, 2] });
      expect(stayed.reason).toBe('rate limit');
    }),
  );
});
