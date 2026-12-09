import { Effect, Result, Schema } from 'effect';

import { firstPageAnswer, readFirstPage } from './pages.ts';
import { runGhCommand, runOnRunGh } from './process.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import { parsePullRequest, pullRequestQuery } from './pullRequest.ts';
import type { PullRequestFacts } from './pullRequest.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

export interface CurrentRepository {
  nameWithOwner: string;
  defaultBranch: string | undefined;
}

export type { Author } from './author.ts';
export { listBaseChangesSync } from './baseChanges.ts';
export type { BaseChanges } from './baseChanges.ts';
export type { CheckState } from './checks.ts';

export {
  readConversationComments,
  readConversationCommentsSync,
  readReviews,
  readReviewsSync,
} from './conversation.ts';

export type { ConversationComment, ReviewSummary } from './conversation.ts';
export { readPullRequestDetails, readPullRequestDetailsSync } from './details.ts';
export type { PullRequestDetails } from './details.ts';
export { readFailingChecks } from './failingChecks.ts';
export type { FailingCheck } from './failingChecks.ts';
export type { PullRequestTarget } from './pages.ts';
export { readPermission } from './permission.ts';
export type { Permission } from './permission.ts';

export {
  Gh,
  GhCommandError,
  hasGhExitStatus,
  httpStatusesOf,
  isRefusedByGitHub,
  runGhProcess,
  runGhWith,
  runOnRunGh,
} from './process.ts';

export type { RunGh } from './process.ts';
export { GhResponseError } from './response.ts';
export type { GhRead } from './response.ts';
export type { PullRequestFacts, PullRequestState } from './pullRequest.ts';
export { findRepositorySync } from './repository.ts';
export type { Repository } from './repository.ts';
export type { Activity, BotReview } from './reviews.ts';

export {
  readFailedLog,
  readJob,
  readJobSync,
  readLatestAttemptSync,
  readLatestCompletedRun,
  readRunJobs,
  readRunJobsSync,
} from './runs.ts';

export type { RunJob, WorkflowRun } from './runs.ts';
export { readReviewThreads, readReviewThreadsSync } from './threads.ts';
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

export const readPullRequest = (number: number): GhRead<PullRequestFacts> =>
  runAndParse(askForPullRequest(repositoryOfGh, number), parseVerdictFacts);

const currentRepositoryQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    defaultBranchRef { name }
  }
}`;

// A repository without commits has no default branch.
const decodeCurrentRepository = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        nameWithOwner: Schema.String,
        defaultBranchRef: Schema.NullOr(Schema.Struct({ name: Schema.String })),
      }),
    }),
  }),
);

const parseCurrentRepository = (
  output: string,
): Result.Result<CurrentRepository, GhResponseError> =>
  Result.map(decodeCurrentRepository(output), (response) => {
    const { nameWithOwner, defaultBranchRef } = response.data.repository;

    return { nameWithOwner, defaultBranch: defaultBranchRef?.name };
  });

// Reads the repository that gh uses, as `owner/name`, and its default branch.
export const readCurrentRepository: GhRead<CurrentRepository> = runAndParse(
  ['api', 'graphql', ...repositoryOfGh, '-f', `query=${currentRepositoryQuery}`],
  parseCurrentRepository,
);

// Reads a pull request for a watcher, in the repository that the watcher names.
export const readWatchedPullRequest = (
  repository: Repository,
  number: number,
): GhRead<PullRequestFacts> =>
  runAndParse(askForPullRequest(nameRepository(repository), number), parseWatcherFacts);

export const readWatchedPullRequestSync = (
  repository: Repository,
  number: number,
  runGh: RunGh,
): PullRequestFacts => runOnRunGh(readWatchedPullRequest(repository, number), runGh);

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
  runGhCommand(askForEvents(url, timeoutSeconds)).pipe(
    Effect.as<ListenResult>({ outcome: 'event' }),
    Effect.catchTag('GhCommandError', (error) => Effect.succeed(answerListenFailure(error))),
  );

export const listenForEventsSync = (
  url: string,
  timeoutSeconds: number,
  runGh: RunGh,
): ListenResult => runOnRunGh(listenForEvents(url, timeoutSeconds), runGh);
