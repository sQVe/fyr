import { Console, Effect } from 'effect';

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
