import type { Effect, FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../../core/git.ts';
import type { Lock } from '../../core/lock.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { reportArgumentProblem } from '../output.ts';
import { runPrFeedbackCommand } from './feedback/feedback.ts';
import { runPrMergeCommand } from './merge.ts';
import { runPrParentCommand } from './parent.ts';
import { runPrRebasedCommand } from './rebased.ts';
import { runPrRestackCommand } from './restack.ts';
import { runPrStackCommand } from './stack.ts';
import { runPrStatusCommand } from './status.ts';
import { runPrWaitCommand } from './wait.ts';

export interface CliEffects {
  ghRepository: string | undefined;
  // The folder in which each `pr feedback` read makes a new folder for its full logs.
  temporaryFolder: string;
}

export type ParsedNumber = { number: number } | { problem: string };

export interface PrArgumentHandling {
  parsePullRequestNumber: (number: string) => ParsedNumber;
  reportArgumentProblem: (problem: string) => Effect.Effect<number>;
}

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

export const runPrCommand = (
  prArguments: string[],
  effects: CliEffects,
  usage: string,
): Effect.Effect<
  number,
  never,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> => {
  const [command, ...commandArguments] = prArguments;
  const reportProblem = (problem: string) => reportArgumentProblem(problem, usage);

  const argumentHandling = {
    parsePullRequestNumber,
    reportArgumentProblem: reportProblem,
  };

  if (command === undefined) {
    return reportProblem('pr needs a command');
  }

  if (command === 'status') {
    return runPrStatusCommand(commandArguments, argumentHandling);
  }

  if (command === 'stack') {
    return runPrStackCommand(commandArguments, effects.ghRepository, argumentHandling);
  }

  if (command === 'parent') {
    return runPrParentCommand(commandArguments, effects.ghRepository, reportProblem);
  }

  if (command === 'rebased') {
    return runPrRebasedCommand(commandArguments, reportProblem);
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

  if (command === 'restack') {
    return runPrRestackCommand(commandArguments, effects.ghRepository, argumentHandling);
  }

  return reportProblem(`unknown pr command '${command}'`);
};
