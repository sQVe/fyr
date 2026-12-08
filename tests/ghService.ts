import { Effect } from 'effect';

import { Gh, runGhWith } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';

interface Recorded<Value> {
  calls: string[][];
  value: Value;
}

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

const record = (runGh: RunGh, calls: string[][]): RunGh => {
  return (ghArguments) => {
    calls.push(ghArguments);

    return runGh(ghArguments);
  };
};

// Runs a reader on the Gh service and through `RunGh`, each with a fresh gh from `makeRunGh`, and
// returns the calls and the value of each run.
export const readBothWays = <Value, Failure>(
  read: Effect.Effect<Value, Failure, Gh>,
  readSync: (runGh: RunGh) => Value,
  makeRunGh: () => RunGh,
): Effect.Effect<{ effect: Recorded<Value>; sync: Recorded<Value> }, Failure> => {
  const effectCalls: string[][] = [];
  const syncCalls: string[][] = [];
  const syncValue = readSync(record(makeRunGh(), syncCalls));
  const reading = read.pipe(withGh(record(makeRunGh(), effectCalls)));

  return reading.pipe(
    Effect.map((value) => ({
      effect: { calls: effectCalls, value },
      sync: { calls: syncCalls, value: syncValue },
    })),
  );
};
