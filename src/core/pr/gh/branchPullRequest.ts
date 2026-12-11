import { Effect, Result, Schema } from 'effect';

import { readPullRequestsOfBranch } from './headPullRequests.ts';
import type { Gh, GhCommandError } from './process.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';
import type { GhRead, GhResponseError } from './response.ts';

// The current branch is the head of no open pull request, or of several.
export class BranchPullRequestError extends Schema.TaggedError<
  BranchPullRequestError,
  { readonly brand: unique symbol }
>()('BranchPullRequestError', { message: Schema.String }) {}

// gh fills `{branch}` from the branch that is checked out in the working directory.
const checkedOutBranch = ['-F', 'branch={branch}'];

// A fork can open a pull request from a branch of the same name, and that one is never the
// caller's.
export const readOwnHeads = (
  repositoryFields: string[],
  branchFields: string[],
): GhRead<number[]> =>
  Effect.map(readPullRequestsOfBranch(repositoryFields, branchFields), ({ pullRequests }) =>
    pullRequests
      .filter((pullRequest) => !pullRequest.isCrossRepository)
      .map((pullRequest) => pullRequest.number),
  );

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
  readOwnHeads(repositoryFields, checkedOutBranch).pipe(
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
