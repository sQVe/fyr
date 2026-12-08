import { Effect, Result, Schema } from 'effect';

import { firstPageAnswer, readFirstPage } from './pages.ts';
import { runOnRunGh } from './process.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhResponseError } from './response.ts';

// The current branch is the head of no open pull request, or of several.
export class BranchPullRequestError extends Schema.TaggedError<
  BranchPullRequestError,
  { readonly brand: unique symbol }
>()('BranchPullRequestError', { message: Schema.String }) {}

const branchQuery = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: OPEN, first: 100) {
      pageInfo { hasNextPage }
      nodes { number isCrossRepository }
    }
  }
}`;

// gh fills `{branch}` from the branch that is checked out in the working directory.
const askForBranchPullRequests = (repositoryFields: string[]): string[] => [
  'api',
  'graphql',
  ...repositoryFields,
  '-F',
  'branch={branch}',
  '-f',
  `query=${branchQuery}`,
];

const decodeBranchPullRequests = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        pullRequests: firstPageAnswer(
          Schema.Struct({ number: Schema.Int, isCrossRepository: Schema.Boolean }),
        ),
      }),
    }),
  }),
);

// A fork can open a pull request from a branch of the same name, and that one is never the
// caller's.
const parseBranchPullRequests = (output: string): Result.Result<number[], GhResponseError> =>
  Result.gen(function* () {
    const answer = yield* decodeBranchPullRequests(output);
    const pullRequests = yield* readFirstPage(answer.data.repository.pullRequests, 'pullRequests');

    return pullRequests
      .filter((pullRequest) => !pullRequest.isCrossRepository)
      .map((pullRequest) => pullRequest.number);
  });

const pickBranchPullRequest = ([first, second]: number[]): Result.Result<
  number,
  BranchPullRequestError
> => {
  if (first === undefined) {
    return Result.fail(
      new BranchPullRequestError({
        message:
          'no open pull request from this repository has the current branch as its head; ' +
          'pass a pull request number',
      }),
    );
  }

  if (second !== undefined) {
    return Result.fail(
      new BranchPullRequestError({
        message:
          `the open pull requests #${first} and #${second} both have the current branch as ` +
          'their head; pass a pull request number',
      }),
    );
  }

  return Result.succeed(first);
};

const findBranchPullRequestIn = (
  repositoryFields: string[],
): Effect.Effect<number, GhCommandError | GhResponseError | BranchPullRequestError, Gh> =>
  runAndParse(askForBranchPullRequests(repositoryFields), parseBranchPullRequests).pipe(
    Effect.flatMap((numbers) => Effect.fromResult(pickBranchPullRequest(numbers))),
  );

export const findBranchPullRequest: Effect.Effect<
  number,
  GhCommandError | GhResponseError | BranchPullRequestError,
  Gh
> = findBranchPullRequestIn(repositoryOfGh);

export const findBranchPullRequestOf = (
  repository: Repository,
): Effect.Effect<number, GhCommandError | GhResponseError | BranchPullRequestError, Gh> =>
  findBranchPullRequestIn(nameRepository(repository));

export const findBranchPullRequestOfSync = (repository: Repository, runGh: RunGh): number =>
  runOnRunGh(findBranchPullRequestOf(repository), runGh);
