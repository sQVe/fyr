import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git, RunGit } from '../../core/git.ts';
import type { Lock } from '../../core/lock.ts';
import type { Gh, RunGh } from '../../core/pr/gh/gh.ts';
import { describeArgumentProblem, reportArgumentProblem } from '../output.ts';
import type { CliOutput } from '../output.ts';
import { runPrFeedbackCommand } from './feedback/feedback.ts';
import { runPrMergeCommand } from './merge.ts';
import { runPrParentCommand } from './parent.ts';
import { runPrRebasedCommand } from './rebased.ts';
import { runPrStackCommand } from './stack.ts';
import { runPrStatusCommand } from './status.ts';
import { runPrWaitCommand } from './wait.ts';

export interface CliEffects {
  runGh: RunGh;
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

  if (command === 'parent') {
    return runPrParentCommand(commandArguments, output, effects, rejectArguments);
  }

  return rejectArguments(`unknown pr command '${command}'`);
};

export const runPrCommand = (
  prArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  usage: string,
): Effect.Effect<
  number,
  never,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> => {
  const [command, ...commandArguments] = prArguments;
  const rejectArguments = (problem: string): number => rejectPrArguments(problem, output, usage);

  const argumentHandling = {
    parsePullRequestNumber,
    rejectArguments,
    reportArgumentProblem: (problem: string) => reportArgumentProblem(problem, usage),
  };

  if (command === undefined) {
    return Effect.sync(() => rejectArguments('pr needs a command'));
  }

  if (command === 'status') {
    return runPrStatusCommand(commandArguments, argumentHandling);
  }

  if (command === 'stack') {
    return runPrStackCommand(commandArguments, effects.ghRepository, argumentHandling);
  }

  if (command === 'feedback') {
    return runPrFeedbackCommand(commandArguments, effects, argumentHandling);
  }

  if (command === 'wait') {
    return runPrWaitCommand(commandArguments, argumentHandling);
  }

  if (command === 'merge') {
    return runPrMergeCommand(commandArguments, argumentHandling);
  }

  if (command === 'rebased') {
    return runPrRebasedCommand(commandArguments, argumentHandling.reportArgumentProblem);
  }

  return Effect.sync(() =>
    runSynchronousPrCommand(command, commandArguments, output, effects, argumentHandling),
  );
};
