import { readBoolean, readData, readNodes, readNumber, readRecord } from './json.ts';
import { GhExitError } from './process.ts';
import type { RunGh } from './process.ts';
import { parsePullRequest, pullRequestQuery } from './pullRequest.ts';
import type { PullRequestFacts } from './pullRequest.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';

export type { Author } from './author.ts';
export { listBaseChanges } from './baseChanges.ts';
export type { BaseChanges } from './baseChanges.ts';
export type { CheckState } from './checks.ts';
export { readConversationComments, readReviews } from './conversation.ts';
export type { ConversationComment, ReviewSummary } from './conversation.ts';
export { readPullRequestDetails } from './details.ts';
export type { PullRequestDetails } from './details.ts';
export { readFailingChecks } from './failingChecks.ts';
export type { FailingCheck } from './failingChecks.ts';
export type { PullRequestTarget } from './pages.ts';
export { readPermission } from './permission.ts';
export type { Permission } from './permission.ts';
export { GhExitError, hasGhExitStatus, isRefusedByGitHub, runGhProcess } from './process.ts';
export type { RunGh } from './process.ts';
export type { PullRequestFacts, PullRequestState } from './pullRequest.ts';
export { findRepository } from './repository.ts';
export type { Repository } from './repository.ts';
export type { Activity, BotReview } from './reviews.ts';

export {
  readFailedLog,
  readJob,
  readLatestAttempt,
  readLatestCompletedRun,
  readRunJobs,
} from './runs.ts';

export type { RunJob, WorkflowRun } from './runs.ts';
export { readReviewThreads } from './threads.ts';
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

const fetchPullRequest = (repositoryFields: string[], number: number, runGh: RunGh): string =>
  runGh([
    'api',
    'graphql',
    ...repositoryFields,
    '-F',
    `number=${number}`,
    '-f',
    `query=${pullRequestQuery}`,
  ]);

export const readPullRequest = (number: number, runGh: RunGh): PullRequestFacts => {
  const output = fetchPullRequest(repositoryOfGh, number, runGh);

  return parsePullRequest(output, 'verdict');
};

// Reads a pull request for a watcher. A pull request that merged or closed can outlive its base
// branch, and a watcher still reports how it ended. No rule of the base applies to it then.
export const readWatchedPullRequest = (
  repository: Repository,
  number: number,
  runGh: RunGh,
): PullRequestFacts => {
  const repositoryFields = nameRepository(repository);
  const output = fetchPullRequest(repositoryFields, number, runGh);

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

// gh fills `{branch}` from the branch that is checked out in the working directory. A fork can
// open a pull request from a branch of the same name, and that one is never the caller's.
const findBranchPullRequestIn = (repositoryFields: string[], runGh: RunGh): number => {
  const output = runGh([
    'api',
    'graphql',
    ...repositoryFields,
    '-F',
    'branch={branch}',
    '-f',
    `query=${branchQuery}`,
  ]);

  const data = readData(output);
  const repository = readRecord(data, 'repository');

  const [first, second] = readNodes(repository, 'pullRequests')
    .filter((node) => !readBoolean(node, 'isCrossRepository'))
    .map((node) => readNumber(node, 'number'));

  if (first === undefined) {
    throw new Error(
      'no open pull request from this repository has the current branch as its head; ' +
        'pass a pull request number',
    );
  }

  if (second !== undefined) {
    throw new Error(
      `the open pull requests #${first} and #${second} both have the current branch as their ` +
        'head; pass a pull request number',
    );
  }

  return first;
};

export const findBranchPullRequest = (runGh: RunGh): number =>
  findBranchPullRequestIn(repositoryOfGh, runGh);

export const findBranchPullRequestOf = (repository: Repository, runGh: RunGh): number => {
  const repositoryFields = nameRepository(repository);

  return findBranchPullRequestIn(repositoryFields, runGh);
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
    const timedOut = error instanceof GhExitError && error.exitStatus === timeoutExitStatus;

    if (timedOut) {
      return { outcome: 'timeout' };
    }

    const message = error instanceof Error ? error.message : String(error);

    return { outcome: 'failed', message };
  }
};
