import { Cause, Console, Effect, PlatformError, Predicate } from 'effect';
import type { Result } from 'effect';

export interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

// The platform's message names only the operation and the path. The message of the system's error
// also says what went wrong, such as `ENOSPC: no space left on device`.
export const describeError = (error: unknown): string => {
  if (PlatformError.isPlatformError(error) && error.cause instanceof Error) {
    return error.cause.message;
  }

  return error instanceof Error ? error.message : String(error);
};

// A lock release that fails dies after the failure that ended the command, and Effect then makes
// that failure a defect too. The last defect says why the lock remains.
export const findLastDefect = <Failure>(
  cause: Cause.Cause<Failure>,
): Result.Result<unknown, Cause.Cause<Failure>> => {
  const latestFirst = Cause.fromReasons(cause.reasons.toReversed());

  return Cause.findDefect(latestFirst);
};

export const describeArgumentProblem = (problem: string, usage: string): string =>
  `fyr: ${problem}\n${usage}`;

export const reportArgumentProblem = (problem: string, usage: string): Effect.Effect<number> => {
  // `usage` ends with a line feed, and `Console.error` adds its own.
  const lines = describeArgumentProblem(problem, usage).slice(0, -1);

  return Console.error(lines).pipe(Effect.as(2));
};

const missingToolExitCode = 4;

// A command that could not run exits 4 when a tool it runs is not installed, and 2 otherwise.
export const findStopExitCode = (stop: unknown): number => {
  const isToolMissing = Predicate.hasProperty(stop, 'isToolMissing') && stop.isToolMissing === true;

  return isToolMissing ? missingToolExitCode : 2;
};
