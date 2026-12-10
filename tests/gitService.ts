import { Effect } from 'effect';

import { Git, runGitWith } from '../src/core/git.ts';
import type { RunGit } from '../src/core/git.ts';

// Runs `effect` with a `Git` whose calls `runGit` answers in place of the git process.
export const withGit =
  (runGit: RunGit) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value, Failure, Exclude<Services, Git>> =>
    Effect.provideService(effect, Git, { run: runGitWith(runGit) });
