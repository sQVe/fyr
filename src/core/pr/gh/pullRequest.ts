import { Result } from 'effect';

import { nameApp, readBaseBranch, readChecks, satisfies } from './checks.ts';
import type { Check } from './checks.ts';
import {
  readBoolean,
  readData,
  readNodes,
  readOptionalRecord,
  readRecord,
  readRecordList,
  readString,
} from './json.ts';
import type { JsonRecord } from './json.ts';
import { failResponse } from './response.ts';
import type { GhResponseError } from './response.ts';
import { readActivityByOthers, readBotReviews, readChangeRequesters } from './reviews.ts';
import type { Activity, BotReview } from './reviews.ts';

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

// A list that asks for its first page is read with `readNodes`, which refuses a second page. A list
// that asks for its last page holds the newest entries, and older ones are not needed. The list of
// files asks for no page mark, so a pull request that changes more than 100 files is still read.
export const pullRequestQuery = `query($owner: String!, $name: String!, $number: Int!) {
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

export const toPullRequestState = (
  reported: string,
): Result.Result<PullRequestState, GhResponseError> => {
  const state = pullRequestStates.get(reported);

  if (state === undefined) {
    return failResponse(`gh returned an unknown pull request state: '${reported}'`);
  }

  return Result.succeed(state);
};

const readPullRequestState = (pullRequest: JsonRecord): PullRequestState =>
  Result.getOrThrowWith(
    toPullRequestState(readString(pullRequest, 'state')),
    (error) => new Error(error.message),
  );

// GitHub has no list of the files when it cannot make the diff of the pull request.
const readChangedFiles = (pullRequest: JsonRecord): string[] | undefined => {
  const files = readOptionalRecord(pullRequest, 'files');

  if (files === undefined) {
    return undefined;
  }

  return readRecordList(files, 'nodes').map((file) => readString(file, 'path'));
};

export const parsePullRequest = (output: string, reader: Reader): PullRequestFacts => {
  const data = readData(output);
  const repository = readRecord(data, 'repository');
  const pullRequest = readRecord(repository, 'pullRequest');
  const viewer = readRecord(data, 'viewer');
  const head = readString(pullRequest, 'headRefOid');
  const state = readPullRequestState(pullRequest);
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
