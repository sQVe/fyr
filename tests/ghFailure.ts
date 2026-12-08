import { Effect } from 'effect';

// Runs `effect`, which must fail, and returns its failure. A success is a defect of the test.
export const failureOf = <Value, Failure, Services>(
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<Failure, never, Services> => Effect.flip(effect).pipe(Effect.orDie);
