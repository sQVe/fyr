import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { RunGit } from '../../core/git.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import type { WaitEffects } from '../../core/pr/wait/wait.ts';
import type { CliOutput } from '../output.ts';
import { runPrFeedbackCommand } from './feedback/feedback.ts';
import { runPrParentCommand } from './parent.ts';
import { runPrRebasedCommand } from './rebased.ts';
import { runPrStackCommand } from './stack.ts';
import { runPrStatusCommand } from './status.ts';
import { runPrWaitCommand } from './wait.ts';

export interface CliEffects extends WaitEffects {
  runGit: RunGit;
  ghRepository: string | undefined;
  // The folder in which each `pr feedback` read makes a new folder for its full logs.
  temporaryFolder: string;
}

export type ParsedNumber = { number: number } | { problem: string };

export type RejectPrArguments = (problem: string) => number;

export interface PrArgumentHandling {
  parsePullRequestNumber: (number: string) => ParsedNumber;
  rejectArguments: RejectPrArguments;
  // The same report as `rejectArguments`, on the console, for a command that runs on Effect.
  reportArgumentProblem: (problem: string) => Effect.Effect<number>;
}

const describeArgumentProblem = (problem: string, usage: string): string =>
  `fyr: ${problem}\n${usage}`;

const rejectPrArguments = (problem: string, output: CliOutput, usage: string): number => {
  output.stderr(describeArgumentProblem(problem, usage));

  return 2;
};

const pullRequestNumberPattern = /^[1-9]\d*$/u;

// GitHub's GraphQL `Int` is a signed 32-bit integer.
const largestPullRequestNumber = 2_147_483_647;

const parsePullRequestNumber = (number: string): ParsedNumber => {
  if (!pullRequestNumberPattern.test(number)) {
    return { problem: `'${number}' is not a pull request number` };
  }

  const parsedNumber = Number(number);

  if (parsedNumber > largestPullRequestNumber) {
    const limit = String(largestPullRequestNumber);

    return { problem: `'${number}' is above the largest pull request number, ${limit}` };
  }

  return { number: parsedNumber };
};

const runSynchronousPrCommand = (
  command: string,
  commandArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  argumentHandling: PrArgumentHandling,
): number => {
  const { rejectArguments } = argumentHandling;

  if (command === 'stack') {
    return runPrStackCommand(commandArguments, output, effects, argumentHandling);
  }

  if (command === 'parent') {
    return runPrParentCommand(commandArguments, output, effects, rejectArguments);
  }

  if (command === 'rebased') {
    return runPrRebasedCommand(commandArguments, output, effects.runGit, rejectArguments);
  }

  if (command === 'wait') {
    return runPrWaitCommand(commandArguments, output, effects, argumentHandling);
  }

  return rejectArguments(`unknown pr command '${command}'`);
};

export const runPrCommand = (
  prArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  usage: string,
): Effect.Effect<number, never, Gh | FileSystem.FileSystem> => {
  const [command, ...commandArguments] = prArguments;
  const rejectArguments = (problem: string): number => rejectPrArguments(problem, output, usage);

  const reportArgumentProblem = (problem: string) => {
    // The message ends with the line feed of `usage`, and `Console.error` adds its own.
    const lines = describeArgumentProblem(problem, usage).slice(0, -1);

    return Console.error(lines).pipe(Effect.as(2));
  };

  const argumentHandling = { parsePullRequestNumber, rejectArguments, reportArgumentProblem };

  if (command === undefined) {
    return Effect.sync(() => rejectArguments('pr needs a command'));
  }

  if (command === 'status') {
    return runPrStatusCommand(commandArguments, argumentHandling);
  }

  if (command === 'feedback') {
    return runPrFeedbackCommand(commandArguments, output, effects, argumentHandling);
  }

  return Effect.sync(() =>
    runSynchronousPrCommand(command, commandArguments, output, effects, argumentHandling),
  );
};
