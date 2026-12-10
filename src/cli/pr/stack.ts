import { Console, Effect } from 'effect';

import { readCurrentBranch } from '../../core/git.ts';
import type { Git, GitCommandError } from '../../core/git.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../../core/pr/gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError } from '../../core/pr/gh/gh.ts';
import { describeStack, planStack } from '../../core/pr/stack/stack.ts';
import type { StackInput, StackPlan } from '../../core/pr/stack/stack.ts';
import type { Command } from '../options.ts';
import { printLines } from '../output.ts';
import { findPullRequestNumberProblem } from './number.ts';
import type { CliEffects } from './pr.ts';
import { isRepositoryOverridden } from './repositoryOverride.ts';
import { catchPrStops } from './stop.ts';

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
  Effect.fn('runPrStack')(function* (numbers: number[], isOnly: boolean) {
    const plan = planStack(yield* readStackInput(numbers, isOnly));
    const description = describeStack(plan);

    if (description !== '') {
      yield* printLines(description);
    }

    for (const problem of plan.problems) {
      yield* Console.error(`fyr: pr stack: ${problem}`);
    }

    return findStackExitCode(plan);
  }, catchPrStops('stack'));

const pullRequests = {
  name: '<pr>',
  isRepeated: true,
  check: findPullRequestNumberProblem,
};

export const prStackCommand: Command<Pick<CliEffects, 'ghRepository'>, Gh | Git> = {
  spec: { name: 'pr stack', positionals: [pullRequests] },
  run: ({ positionals }, { ghRepository }) => {
    if (isRepositoryOverridden(ghRepository)) {
      return Console.error('fyr: pr stack needs --only when GH_REPO names the repository').pipe(
        Effect.as(2),
      );
    }

    return runPrStack(positionals.map(Number), false);
  },
};

export const prStackOnlyCommand: Command<unknown, Gh | Git> = {
  spec: {
    name: 'pr stack --only',
    positionals: [{ ...pullRequests, missing: 'pr stack --only needs a pull request number' }],
  },
  run: ({ positionals }) => runPrStack(positionals.map(Number), true),
};
