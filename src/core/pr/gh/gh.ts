import { Effect, Result, Schema } from 'effect';

import { Gh, GhCommandError } from './process.ts';
import type { RunGh } from './process.ts';
import { parsePullRequest, pullRequestQuery } from './pullRequest.ts';
import type { PullRequestFacts } from './pullRequest.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';
import {
  decodeGhResponse,
  firstPageAnswer,
  readFirstPage,
  runAndParse,
  runAndParseSync,
} from './response.ts';
import type { GhResponseError } from './response.ts';

export type { Author } from './author.ts';
export { listBaseChangesSync } from './baseChanges.ts';
export type { BaseChanges } from './baseChanges.ts';
export type { CheckState } from './checks.ts';
export { readConversationCommentsSync, readReviewsSync } from './conversation.ts';
export type { ConversationComment, ReviewSummary } from './conversation.ts';
export { readPullRequestDetailsSync } from './details.ts';
export type { PullRequestDetails } from './details.ts';
export { readFailingChecksSync } from './failingChecks.ts';
export type { FailingCheck } from './failingChecks.ts';
export type { PullRequestTarget } from './pages.ts';
export { readPermissionSync } from './permission.ts';
export type { Permission } from './permission.ts';

export {
  Gh,
  GhCommandError,
  hasGhExitStatus,
  isRefusedByGitHub,
  runGhProcess,
  runGhWith,
} from './process.ts';

export type { RunGh } from './process.ts';
export { GhResponseError } from './response.ts';
export type { PullRequestFacts, PullRequestState } from './pullRequest.ts';
export { findRepositorySync } from './repository.ts';
export type { Repository } from './repository.ts';
export type { Activity, BotReview } from './reviews.ts';

export {
  readFailedLogSync,
  readJobSync,
  readLatestAttemptSync,
  readLatestCompletedRunSync,
  readRunJobsSync,
} from './runs.ts';

export type { RunJob, WorkflowRun } from './runs.ts';
export { readReviewThreadsSync } from './threads.ts';
export type { ReviewThread } from './threads.ts';

export {
  addPullRequestComment,
  replyToThread,
  rerunJob,
  resolveThread,
  updatePullRequestBody,
} from './writes.ts';

export type ListenResult =
  | { outcome: 'event' }
  | { outcome: 'timeout' }
  | { outcome: 'failed'; message: string };

type Read<Value> = Effect.Effect<Value, GhCommandError | GhResponseError, Gh>;

// The current branch is the head of no open pull request, or of several.
export class BranchPullRequestError extends Schema.TaggedError<
  BranchPullRequestError,
  { readonly brand: unique symbol }
>()('BranchPullRequestError', { message: Schema.String }) {}

const askForPullRequest = (repositoryFields: string[], number: number): string[] => [
  'api',
  'graphql',
  ...repositoryFields,
  '-F',
  `number=${number}`,
  '-f',
  `query=${pullRequestQuery}`,
];

const parseVerdictFacts = (output: string) => parsePullRequest(output, 'verdict');

// A pull request that merged or closed can outlive its base branch, and a watcher still reports how
// it ended. No rule of the base applies to it then.
const parseWatcherFacts = (output: string) => parsePullRequest(output, 'watcher');

export const readPullRequest = (number: number): Read<PullRequestFacts> =>
  runAndParse(askForPullRequest(repositoryOfGh, number), parseVerdictFacts);

// Reads a pull request for a watcher, in the repository that the watcher names.
export const readWatchedPullRequest = (
  repository: Repository,
  number: number,
): Read<PullRequestFacts> =>
  runAndParse(askForPullRequest(nameRepository(repository), number), parseWatcherFacts);

export const readWatchedPullRequestSync = (
  repository: Repository,
  number: number,
  runGh: RunGh,
): PullRequestFacts =>
  runAndParseSync(runGh, askForPullRequest(nameRepository(repository), number), parseWatcherFacts);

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
          Schema.Struct({ number: Schema.Finite, isCrossRepository: Schema.Boolean }),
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

export const findBranchPullRequestOfSync = (repository: Repository, runGh: RunGh): number => {
  const ghArguments = askForBranchPullRequests(nameRepository(repository));
  const numbers = runAndParseSync(runGh, ghArguments, parseBranchPullRequests);

  return Result.getOrThrow(pickBranchPullRequest(numbers));
};

// The event types `gh event listen` offers for a pull request. A review comment and a reply in a
// thread each count as a submitted review. None of the types reports a comment in the conversation.
const eventTypes = [
  'com.github.pull_request.review.submitted.v1',
  'com.github.pull_request.state.changed.v1',
  'com.github.pull_request.head.changed.v1',
  'com.github.pull_request.merge_conflict.v1',
  'com.github.pull_request.check_suite.status.changed.v1',
];

const timeoutExitStatus = 8;

const askForEvents = (url: string, timeoutSeconds: number): string[] => [
  'event',
  'listen',
  '--resource',
  url,
  '--event',
  eventTypes.join(','),
  '--timeout',
  `${timeoutSeconds}s`,
];

const answerListenFailure = (error: GhCommandError): ListenResult =>
  error.exitStatus === timeoutExitStatus
    ? { outcome: 'timeout' }
    : { outcome: 'failed', message: error.message };

// Returns when gh prints the first event. The event only says that something changed, so the
// caller reads the pull request again.
export const listenForEvents = (
  url: string,
  timeoutSeconds: number,
): Effect.Effect<ListenResult, never, Gh> =>
  Effect.service(Gh).pipe(
    Effect.flatMap((gh) => gh.run(askForEvents(url, timeoutSeconds))),
    Effect.as<ListenResult>({ outcome: 'event' }),
    Effect.catchTag('GhCommandError', (error) => Effect.succeed(answerListenFailure(error))),
  );

export const listenForEventsSync = (
  url: string,
  timeoutSeconds: number,
  runGh: RunGh,
): ListenResult => {
  try {
    runGh(askForEvents(url, timeoutSeconds));

    return { outcome: 'event' };
  } catch (error) {
    if (error instanceof GhCommandError) {
      return answerListenFailure(error);
    }

    const message = error instanceof Error ? error.message : String(error);

    return { outcome: 'failed', message };
  }
};
