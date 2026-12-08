import { Effect } from 'effect';

import { Gh, runGhWith } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';

// Runs `effect` with a `Gh` whose calls `runGh` answers in place of the gh process.
export const withGh =
  (runGh: RunGh) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value, Failure, Exclude<Services, Gh>> =>
    effect.pipe(
      Effect.updateService(Gh, () => ({ run: runGhWith(runGh) })),
      Effect.provide(Gh.layer),
    );
