import { Effect } from 'effect';

import { Git, GitCommandError } from '../src/core/git.ts';
import type { RunGit } from '../src/core/git.ts';
import { CommandFailureError } from '../src/core/process.ts';

// A git that ran and failed fails the call. Any other throw, such as from a git that refuses every
// call, is a bug of the test.
const runGitWith =
  (runGit: RunGit) => (gitArguments: readonly string[], environment?: NodeJS.ProcessEnv) =>
    Effect.suspend(() => {
      try {
        return Effect.succeed(runGit([...gitArguments], environment));
      } catch (error) {
        if (error instanceof GitCommandError) {
          return Effect.fail(error);
        }

        if (error instanceof CommandFailureError) {
          const { message, exitStatus } = error;

          return Effect.fail(new GitCommandError({ message, exitStatus, isToolMissing: false }));
        }

        return Effect.die(error);
      }
    });

// Runs `effect` with a `Git` whose calls `runGit` answers in place of the git process.
export const withGit =
  (runGit: RunGit) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value, Failure, Exclude<Services, Git>> =>
    Effect.provideService(effect, Git, { run: runGitWith(runGit) });
