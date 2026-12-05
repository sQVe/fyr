import { nameApp, readBaseBranch, readChecks, satisfies } from './ghChecks.ts';
import type { Check } from './ghChecks.ts';
import { GhExitError } from './ghProcess.ts';
import type { RunGh } from './ghProcess.ts';
import { nameRepository, repositoryOfGh } from './ghRepository.ts';
import type { Repository } from './ghRepository.ts';
import {
  readBoolean,
  readData,
  readNodes,
  readNumber,
  readOptionalRecord,
  readRecord,
  readRecordList,
  readString,
} from './ghResponse.ts';
import type { JsonRecord } from './ghResponse.ts';
import { readActivityByOthers, readBotReviews, readChangeRequesters } from './ghReviews.ts';
import type { Activity, BotReview } from './ghReviews.ts';

export { listBaseChanges } from './ghBaseChanges.ts';
export type { BaseChanges } from './ghBaseChanges.ts';
export type { CheckState } from './ghChecks.ts';
export { GhExitError, runGhProcess } from './ghProcess.ts';
export type { RunGh } from './ghProcess.ts';
export { findRepository } from './ghRepository.ts';
export type { Repository } from './ghRepository.ts';
export type { Activity, BotReview } from './ghReviews.ts';

export type PullRequestState = 'open' | 'merged' | 'closed';

export interface PullRequestFacts {
  // The node ID, which stays when the repository is renamed or moved. The address does not.
  id: string;
  url: string;
  state: PullRequestState;
  head: string;
  // The commit that the base branch points at. A pull request that ended can outlive that branch.
  baseHead: string | undefined;
  changedFiles: string[] | undefined;
  isDraft: boolean;
  checks: Check[];
  missingCheckNames: string[];
  botReviews: BotReview[];
  unresolvedThreads: number;
  changesRequestedBy: string[];
  mergeState: string;
  mergeable: string;
  requiresUpToDateBranch: boolean;
  activityByOthers: Activity[];
}

type Reader = 'verdict' | 'watcher';

export type ListenResult =
  | { outcome: 'event' }
  | { outcome: 'timeout' }
  | { outcome: 'failed'; message: string };

// A list that asks for its first page is read with `readNodes`, which refuses a second page. A list
// that asks for its last page holds the newest entries, and older ones are not needed. The list of
// files asks for no page mark, so a pull request that changes more than 100 files is still read.
const pullRequestQuery = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      url
      state
      author { login }
      headRefOid
      isDraft
      mergeable
      mergeStateStatus
      baseRef {
        target { oid }
        branchProtectionRule {
          requiresStrictStatusChecks
          requiredStatusChecks { context app { databaseId } }
        }
        rules(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            parameters {
              ... on RequiredStatusChecksParameters {
                strictRequiredStatusChecksPolicy
                requiredStatusChecks { context integrationId }
              }
            }
          }
        }
      }
      files(first: 100) {
        nodes { path }
      }
      comments(last: 100) {
        nodes { id author { login } }
      }
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          isResolved
          comments(last: 100) {
            nodes { id author { login } replyTo { id } pullRequestReview { id } }
          }
        }
      }
      reviews(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          id
          state
          body
          author { __typename login }
          commit { oid }
        }
      }
      reviewRequests(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          requestedReviewer {
            __typename
            ... on Bot { login }
          }
        }
      }
      latestOpinionatedReviews(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          state
          author { __typename login }
        }
      }
      statusCheckRollup {
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            __typename
            ... on CheckRun {
              name
              status
              conclusion
              databaseId
              isRequired(pullRequestNumber: $number)
              checkSuite { app { databaseId } }
            }
            ... on StatusContext {
              context
              state
              isRequired(pullRequestNumber: $number)
            }
          }
        }
      }
    }
  }
}`;

const pullRequestStates = new Map<string, PullRequestState>([
  ['OPEN', 'open'],
  ['MERGED', 'merged'],
  ['CLOSED', 'closed'],
]);

const readState = (pullRequest: JsonRecord): PullRequestState => {
  const reported = readString(pullRequest, 'state');
  const state = pullRequestStates.get(reported);

  if (state === undefined) {
    throw new Error(`gh returned an unknown pull request state: '${reported}'`);
  }

  return state;
};

// GitHub has no list of the files when it cannot make the diff of the pull request.
const readChangedFiles = (pullRequest: JsonRecord): string[] | undefined => {
  const files = readOptionalRecord(pullRequest, 'files');

  if (files === undefined) {
    return undefined;
  }

  return readRecordList(files, 'nodes').map((file) => readString(file, 'path'));
};

const parsePullRequest = (output: string, reader: Reader): PullRequestFacts => {
  const data = readData(output);
  const repository = readRecord(data, 'repository');
  const pullRequest = readRecord(repository, 'pullRequest');
  const viewer = readRecord(data, 'viewer');
  const head = readString(pullRequest, 'headRefOid');
  const state = readState(pullRequest);
  const mayLackBase = reader === 'watcher' && state !== 'open';
  const baseBranch = readBaseBranch(pullRequest, mayLackBase);
  const { requiredChecks, requiresUpToDateBranch } = baseBranch;
  const reportedChecks = readChecks(pullRequest);

  const checks = reportedChecks.map((check) => ({
    name: check.name,
    state: check.state,
    isRequired: check.isRequired || requiredChecks.some((required) => satisfies(check, required)),
    ...nameApp(check),
  }));

  const missingCheckNames = requiredChecks
    .filter((required) => !reportedChecks.some((check) => satisfies(check, required)))
    .map((required) => required.name);

  const unresolvedThreads = readNodes(pullRequest, 'reviewThreads').filter(
    (thread) => !readBoolean(thread, 'isResolved'),
  );

  return {
    id: readString(pullRequest, 'id'),
    url: readString(pullRequest, 'url'),
    state,
    head,
    baseHead: baseBranch.head,
    changedFiles: readChangedFiles(pullRequest),
    isDraft: readBoolean(pullRequest, 'isDraft'),
    checks,
    missingCheckNames: [...new Set(missingCheckNames)].toSorted(),
    botReviews: readBotReviews(pullRequest, head),
    unresolvedThreads: unresolvedThreads.length,
    changesRequestedBy: readChangeRequesters(pullRequest),
    mergeState: readString(pullRequest, 'mergeStateStatus'),
    mergeable: readString(pullRequest, 'mergeable'),
    requiresUpToDateBranch,
    activityByOthers: readActivityByOthers(pullRequest, viewer),
  };
};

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
