import { readCurrentBranch } from '../../core/git.ts';
import { describeStack, planStack } from '../../core/pr/stack/stack.ts';
import type { StackInput, StackPlan } from '../../core/pr/stack/stack.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../../core/pr/stack/stackReads.ts';
import { describeError } from '../output.ts';
import type { CliOutput } from '../output.ts';
import type { CliEffects, PrArgumentHandling } from './pr.ts';

const readStackInput = (numbers: number[], isOnly: boolean, effects: CliEffects): StackInput => {
  const given = numbers.map((number) => readPullRequestSummary(number, effects.runGh));

  if (isOnly) {
    return { given, repository: undefined };
  }

  const currentBranch = readCurrentBranch(effects.runGit);

  if (currentBranch === undefined) {
    return { given, repository: undefined };
  }

  const openPullRequests = readOpenPullRequests(effects.runGh);

  return { given, repository: { ...openPullRequests, currentBranch } };
};

const findStackExitCode = (plan: StackPlan): number => {
  if (plan.problems.length > 0) {
    return 2;
  }

  const hasOpenLine = plan.lines.some((line) => line.pullRequest.state === 'open');

  return hasOpenLine ? 0 : 1;
};

const runPrStack = (
  numbers: number[],
  isOnly: boolean,
  output: CliOutput,
  effects: CliEffects,
): number => {
  try {
    const plan = planStack(readStackInput(numbers, isOnly, effects));

    output.stdout(describeStack(plan));

    for (const problem of plan.problems) {
      output.stderr(`fyr: pr stack: ${problem}\n`);
    }

    return findStackExitCode(plan);
  } catch (error) {
    output.stderr(`fyr: pr stack stopped: ${describeError(error)}\n`);

    return 2;
  }
};

export const runPrStackCommand = (
  stackArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  { parsePullRequestNumber, rejectArguments }: PrArgumentHandling,
): number => {
  const isOnly = stackArguments[0] === '--only';
  const numberTexts = isOnly ? stackArguments.slice(1) : stackArguments;

  if (isOnly && numberTexts.length === 0) {
    return rejectArguments('pr stack --only needs a pull request number');
  }

  const isRepositoryOverridden = effects.ghRepository !== undefined && effects.ghRepository !== '';

  if (!isOnly && isRepositoryOverridden) {
    output.stderr('fyr: pr stack needs --only when GH_REPO names the repository\n');

    return 2;
  }

  const numbers: number[] = [];

  for (const text of numberTexts) {
    const parsed = parsePullRequestNumber(text);

    if ('problem' in parsed) {
      return rejectArguments(parsed.problem);
    }

    numbers.push(parsed.number);
  }

  return runPrStack(numbers, isOnly, output, effects);
};
