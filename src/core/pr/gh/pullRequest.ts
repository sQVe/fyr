import { Result, Schema } from 'effect';

import {
  baseRefAnswer,
  checkAnswer,
  nameApp,
  satisfies,
  toBaseBranch,
  toReportedChecks,
} from './checks.ts';
import type { Check } from './checks.ts';
import { decodeGhResponse, failResponse, firstPageAnswer, readFirstPage } from './response.ts';
import type { GhResponseError } from './response.ts';
import {
  commentAnswer,
  opinionatedReviewAnswer,
  readActivityByOthers,
  readBotReviews,
  readChangeRequesters,
  reviewAnswer,
  reviewRequestAnswer,
  threadAnswer,
} from './reviews.ts';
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

// GitHub has no list of the files when it cannot make the diff of the pull request, and no rollup
// for a head that no check has reported on.
const pullRequestAnswer = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  state: Schema.String,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  headRefOid: Schema.String,
  isDraft: Schema.Boolean,
  mergeable: Schema.String,
  mergeStateStatus: Schema.String,
  baseRef: Schema.NullOr(baseRefAnswer),
  files: Schema.NullOr(
    Schema.Struct({ nodes: Schema.Array(Schema.Struct({ path: Schema.String })) }),
  ),
  comments: Schema.Struct({ nodes: Schema.Array(commentAnswer) }),
  reviewThreads: firstPageAnswer(threadAnswer),
  reviews: firstPageAnswer(reviewAnswer),
  reviewRequests: firstPageAnswer(reviewRequestAnswer),
  latestOpinionatedReviews: firstPageAnswer(opinionatedReviewAnswer),
  statusCheckRollup: Schema.NullOr(Schema.Struct({ contexts: firstPageAnswer(checkAnswer) })),
});

const decodePullRequest = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({ pullRequest: pullRequestAnswer }),
      viewer: Schema.Struct({ login: Schema.String }),
    }),
  }),
);

const noChecks = { pageInfo: { hasNextPage: false }, nodes: [] };

export const parsePullRequest = (
  output: string,
  reader: Reader,
): Result.Result<PullRequestFacts, GhResponseError> =>
  Result.gen(function* () {
    const { data } = yield* decodePullRequest(output);
    const { pullRequest } = data.repository;
    const head = pullRequest.headRefOid;
    const state = yield* toPullRequestState(pullRequest.state);
    const mayLackBase = reader === 'watcher' && state !== 'open';
    const baseBranch = yield* toBaseBranch(pullRequest.baseRef, mayLackBase);
    const { requiredChecks, requiresUpToDateBranch } = baseBranch;

    const contexts = yield* readFirstPage(
      pullRequest.statusCheckRollup?.contexts ?? noChecks,
      'contexts',
    );

    const reportedChecks = yield* toReportedChecks(contexts);
    const threads = yield* readFirstPage(pullRequest.reviewThreads, 'reviewThreads');
    const reviews = yield* readFirstPage(pullRequest.reviews, 'reviews');
    const reviewRequests = yield* readFirstPage(pullRequest.reviewRequests, 'reviewRequests');

    const opinionatedReviews = yield* readFirstPage(
      pullRequest.latestOpinionatedReviews,
      'latestOpinionatedReviews',
    );

    const lists = { comments: pullRequest.comments.nodes, threads, reviews, reviewRequests };

    const checks = reportedChecks.map((check) => ({
      name: check.name,
      state: check.state,
      isRequired: check.isRequired || requiredChecks.some((required) => satisfies(check, required)),
      ...nameApp(check),
    }));

    const missingCheckNames = requiredChecks
      .filter((required) => !reportedChecks.some((check) => satisfies(check, required)))
      .map((required) => required.name);

    const unresolvedThreads = threads.filter((thread) => !thread.isResolved);
    const ownLogins = { author: pullRequest.author, viewer: data.viewer.login };

    return {
      id: pullRequest.id,
      url: pullRequest.url,
      state,
      head,
      baseHead: baseBranch.head,
      changedFiles: pullRequest.files?.nodes.map((file) => file.path),
      isDraft: pullRequest.isDraft,
      checks,
      missingCheckNames: [...new Set(missingCheckNames)].toSorted(),
      botReviews: readBotReviews(lists, head),
      unresolvedThreads: unresolvedThreads.length,
      changesRequestedBy: readChangeRequesters(opinionatedReviews),
      mergeState: pullRequest.mergeStateStatus,
      mergeable: pullRequest.mergeable,
      requiresUpToDateBranch,
      activityByOthers: readActivityByOthers(lists, ownLogins),
    };
  });
