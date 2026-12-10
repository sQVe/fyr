import { Console, Effect } from 'effect';

import { readCurrentBranch } from '../../core/git.ts';
import type { Git, GitCommandError } from '../../core/git.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../../core/pr/gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError } from '../../core/pr/gh/gh.ts';
import { describeStack, planStack } from '../../core/pr/stack/stack.ts';
import type { StackInput, StackPlan } from '../../core/pr/stack/stack.ts';
import type { PrArgumentHandling } from './pr.ts';
import { reportPrStop, stopOnGhFailure } from './stop.ts';

const readStackInput = Effect.fn('readStackInput')(function* (
  numbers: number[],
  isOnly: boolean,
): Effect.fn.Return<StackInput, GhCommandError | GhResponseError | GitCommandError, Gh | Git> {
  const given = yield* Effect.forEach(numbers, (number) => readPullRequestSummary(number));

  if (isOnly) {
    return { given, repository: undefined };
  }

  const currentBranch = yield* readCurrentBranch;

  if (currentBranch === undefined) {
    return { given, repository: undefined };
  }

  const openPullRequests = yield* readOpenPullRequests;

  return { given, repository: { ...openPullRequests, currentBranch } };
});

const findStackExitCode = (plan: StackPlan): number => {
  if (plan.problems.length > 0) {
    return 2;
  }

  const hasOpenLine = plan.lines.some((line) => line.pullRequest.state === 'open');

  return hasOpenLine ? 0 : 1;
};

const runPrStack: (numbers: number[], isOnly: boolean) => Effect.Effect<number, never, Gh | Git> =
  Effect.fn('runPrStack')(
    function* (numbers: number[], isOnly: boolean) {
      const plan = planStack(yield* readStackInput(numbers, isOnly));
      const description = describeStack(plan);

      if (description !== '') {
        const lines = description.endsWith('\n') ? description.slice(0, -1) : description;

        yield* Console.log(lines);
      }

      for (const problem of plan.problems) {
        yield* Console.error(`fyr: pr stack: ${problem}`);
      }

      return findStackExitCode(plan);
    },
    Effect.catchTag('GitCommandError', (error) => reportPrStop('stack', error)),
    stopOnGhFailure('stack'),
  );

export const runPrStackCommand = (
  stackArguments: string[],
  ghRepository: string | undefined,
  { parsePullRequestNumber, reportArgumentProblem }: PrArgumentHandling,
): Effect.Effect<number, never, Gh | Git> => {
  const isOnly = stackArguments[0] === '--only';
  const numberTexts = isOnly ? stackArguments.slice(1) : stackArguments;

  if (isOnly && numberTexts.length === 0) {
    return reportArgumentProblem('pr stack --only needs a pull request number');
  }

  const isRepositoryOverridden = ghRepository !== undefined && ghRepository !== '';

  if (!isOnly && isRepositoryOverridden) {
    return Console.error('fyr: pr stack needs --only when GH_REPO names the repository').pipe(
      Effect.as(2),
    );
  }

  const numbers: number[] = [];

  for (const text of numberTexts) {
    const parsed = parsePullRequestNumber(text);

    if ('problem' in parsed) {
      return reportArgumentProblem(parsed.problem);
    }

    numbers.push(parsed.number);
  }

  return runPrStack(numbers, isOnly);
};
