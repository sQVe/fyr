import { Console, Effect, Predicate } from 'effect';

export interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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
