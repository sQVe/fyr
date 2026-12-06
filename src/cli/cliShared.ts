import type { RunGit } from '../core/git.ts';
import type { WaitEffects } from '../core/pr/wait/wait.ts';

export interface CliEffects extends WaitEffects {
  runGit: RunGit;
  ghRepository: string | undefined;
  // Makes a new folder for the full logs of one `pr feedback` read and returns its path.
  makeLogFolder: () => string;
}

export interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export type ParsedNumber = { number: number } | { problem: string };

export type RejectPrArguments = (problem: string) => number;

export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const rejectPrArguments = (problem: string, output: CliOutput, usage: string): number => {
  output.stderr(`fyr: ${problem}\n${usage}`);

  return 2;
};

const pullRequestNumberPattern = /^[1-9]\d*$/u;

// GitHub's GraphQL `Int` is a signed 32-bit integer.
const largestPullRequestNumber = 2_147_483_647;

export const parsePullRequestNumber = (number: string): ParsedNumber => {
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
