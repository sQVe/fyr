import { Duration, Effect, Result } from 'effect';

import { readThatDied } from './targets.ts';

// GitHub moves the head of a pull request a moment after a push, and at times only seconds later.
// The pauses before each read add up to 15 seconds.
const readBackCount = 4;

const readBackPauses = Array.from({ length: readBackCount }, (_, index) =>
  Duration.seconds(2 ** index),
);

// Reads a sent write back until it shows. `readProblem` says what the read lacks, or `undefined`
// once the write shows. A read that fails or dies is read again after the next pause, because a rate
// limit or a lost answer can pass. It returns the reason that the write is unknown, if any.
export const readBack: <Services>(
  readProblem: Effect.Effect<string | undefined, { readonly message: string }, Services>,
) => Effect.Effect<string | undefined, never, Services> = Effect.fn('readBack')(function* <
  Services,
>(readProblem: Effect.Effect<string | undefined, { readonly message: string }, Services>) {
  let reason = '';

  for (const pause of readBackPauses) {
    yield* Effect.sleep(pause);

    const read = yield* Effect.result(readProblem).pipe(Effect.catchDefect(readThatDied));

    if (Result.isFailure(read)) {
      reason = read.failure.message;
    } else if (read.success === undefined) {
      return undefined;
    } else {
      reason = read.success;
    }
  }

  return reason;
});
