import { Effect } from 'effect';

import { errorFields } from './errorFields.ts';

// Runs `effect`, which must fail, and returns its failure in a form that Vitest compares in full.
export const failureFields = <Value, Failure, Services>(
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<unknown, never, Services> =>
  Effect.flip(effect).pipe(Effect.orDie, Effect.map(errorFields));
