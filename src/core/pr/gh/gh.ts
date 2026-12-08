import { Effect, Schema } from 'effect';

import { readBoolean, readData, readNodes, readNumber, readRecord } from './json.ts';
import { Gh, GhCommandError } from './process.ts';
import type { RunGh } from './process.ts';
import { parsePullRequest, pullRequestQuery } from './pullRequest.ts';
import type { PullRequestFacts } from './pullRequest.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';

type BranchPullRequest = { number: number } | { problem: string };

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

// gh's output did not hold what fyr reads.
export class GhResponseError extends Schema.TaggedError<
  GhResponseError,
  { readonly brand: unique symbol }
>()('GhResponseError', { message: Schema.String }) {}

// The current branch is the head of no open pull request, or of several.
export class BranchPullRequestError extends Schema.TaggedError<
  BranchPullRequestError,
  { readonly brand: unique symbol }
>()('BranchPullRequestError', { message: Schema.String }) {}

const readGhOutput = <Value>(read: () => Value): Effect.Effect<Value, GhResponseError> =>
  Effect.try({
    try: read,
    catch: (error) => {
      const message = error instanceof Error ? error.message : String(error);

      return new GhResponseError({ message });
    },
  });

const askForPullRequest = (repositoryFields: string[], number: number): string[] => [
  'api',
  'graphql',
  ...repositoryFields,
  '-F',
  `number=${number}`,
  '-f',
  `query=${pullRequestQuery}`,
];

export const readPullRequest = Effect.fn('readPullRequest')(function* (
  number: number,
): Effect.fn.Return<PullRequestFacts, GhCommandError | GhResponseError, Gh> {
  const gh = yield* Gh;
  const output = yield* gh.run(askForPullRequest(repositoryOfGh, number));

  return yield* readGhOutput(() => parsePullRequest(output, 'verdict'));
});

// Reads a pull request for a watcher. A pull request that merged or closed can outlive its base
// branch, and a watcher still reports how it ended. No rule of the base applies to it then.
export const readWatchedPullRequest = (
  repository: Repository,
  number: number,
  runGh: RunGh,
): PullRequestFacts => {
  const repositoryFields = nameRepository(repository);
  const output = runGh(askForPullRequest(repositoryFields, number));

  return parsePullRequest(output, 'watcher');
};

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

// A fork can open a pull request from a branch of the same name, and that one is never the
// caller's.
const readBranchPullRequests = (output: string): number[] => {
  const data = readData(output);
  const repository = readRecord(data, 'repository');

  return readNodes(repository, 'pullRequests')
    .filter((node) => !readBoolean(node, 'isCrossRepository'))
    .map((node) => readNumber(node, 'number'));
};

const pickBranchPullRequest = ([first, second]: number[]): BranchPullRequest => {
  if (first === undefined) {
    return {
      problem:
        'no open pull request from this repository has the current branch as its head; ' +
        'pass a pull request number',
    };
  }

  if (second !== undefined) {
    return {
      problem:
        `the open pull requests #${first} and #${second} both have the current branch as their ` +
        'head; pass a pull request number',
    };
  }

  return { number: first };
};

export const findBranchPullRequest = Effect.fn('findBranchPullRequest')(
  function* (): Effect.fn.Return<
    number,
    GhCommandError | GhResponseError | BranchPullRequestError,
    Gh
  > {
    const gh = yield* Gh;
    const output = yield* gh.run(askForBranchPullRequests(repositoryOfGh));
    const numbers = yield* readGhOutput(() => readBranchPullRequests(output));
    const found = pickBranchPullRequest(numbers);

    if ('problem' in found) {
      return yield* new BranchPullRequestError({ message: found.problem });
    }

    return found.number;
  },
);

export const findBranchPullRequestOf = (repository: Repository, runGh: RunGh): number => {
  const output = runGh(askForBranchPullRequests(nameRepository(repository)));
  const found = pickBranchPullRequest(readBranchPullRequests(output));

  if ('problem' in found) {
    throw new Error(found.problem);
  }

  return found.number;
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

// Returns when gh prints the first event. The event only says that something changed, so the
// caller reads the pull request again.
export const listenForEvents = (
  url: string,
  timeoutSeconds: number,
  runGh: RunGh,
): ListenResult => {
  const ghArguments = [
    'event',
    'listen',
    '--resource',
    url,
    '--event',
    eventTypes.join(','),
    '--timeout',
    `${timeoutSeconds}s`,
  ];

  try {
    runGh(ghArguments);

    return { outcome: 'event' };
  } catch (error) {
    const timedOut = error instanceof GhCommandError && error.exitStatus === timeoutExitStatus;

    if (timedOut) {
      return { outcome: 'timeout' };
    }

    const message = error instanceof Error ? error.message : String(error);

    return { outcome: 'failed', message };
  }
};
