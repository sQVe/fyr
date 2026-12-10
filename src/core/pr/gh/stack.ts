import { Result, Schema } from 'effect';

import { firstPageAnswer, readFirstPage } from './pages.ts';
import { runOnRunGh } from './process.ts';
import type { RunGh } from './process.ts';
import { toPullRequestState } from './pullRequest.ts';
import type { PullRequestState } from './pullRequest.ts';
import { repositoryOfGh } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';
import { readLogin } from './reviews.ts';

export interface PullRequestSummary {
  number: number;
  state: PullRequestState;
  author: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  isHeadProtected: boolean;
}

interface RepositoryPullRequests {
  defaultBranch: string;
  openPullRequests: PullRequestSummary[];
}

const summaryFields = `number
      state
      author { login }
      baseRefName
      headRefName
      headRefOid
      isCrossRepository
      headRef {
        branchProtectionRule { id }
        rules(first: 100) { pageInfo { hasNextPage } nodes { type } }
      }`;

// Every list asks for one page. `readFirstPage` refuses a list that has a second page.
const openPullRequestsQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequests(states: OPEN, first: 100) {
      pageInfo { hasNextPage }
      nodes {
      ${summaryFields}
      }
    }
  }
}`;

const pullRequestSummaryQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${summaryFields}
    }
  }
}`;

// GitHub returns no head ref for a deleted branch.
const headRefAnswer = Schema.NullOr(
  Schema.Struct({
    branchProtectionRule: Schema.NullOr(Schema.Struct({ id: Schema.String })),
    rules: firstPageAnswer(Schema.Struct({ type: Schema.String })),
  }),
);

const summaryAnswer = Schema.Struct({
  number: Schema.Int,
  state: Schema.String,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  baseRefName: Schema.String,
  headRefName: Schema.String,
  headRefOid: Schema.String,
  isCrossRepository: Schema.Boolean,
  headRef: headRefAnswer,
});

const decodeOpenPullRequests = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        defaultBranchRef: Schema.Struct({ name: Schema.String }),
        pullRequests: firstPageAnswer(summaryAnswer),
      }),
    }),
  }),
);

const decodePullRequestSummary = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({ repository: Schema.Struct({ pullRequest: summaryAnswer }) }),
  }),
);

// Rules that apply to every branch, such as required status checks, do not mark a shared base.
const lockingRuleTypes = new Set(['UPDATE', 'DELETION', 'NON_FAST_FORWARD']);

const isHeadProtected = (
  headRef: typeof headRefAnswer.Type,
): Result.Result<boolean, GhResponseError> => {
  if (headRef === null) {
    return Result.succeed(false);
  }

  const hasProtectionRule = headRef.branchProtectionRule !== null;

  return Result.map(readFirstPage(headRef.rules, 'rules'), (rules) => {
    const hasLockingRule = rules.some((rule) => lockingRuleTypes.has(rule.type));

    return hasProtectionRule || hasLockingRule;
  });
};

const toSummary = (
  pullRequest: typeof summaryAnswer.Type,
): Result.Result<PullRequestSummary, GhResponseError> =>
  Result.gen(function* () {
    const state = yield* toPullRequestState(pullRequest.state);
    const isProtected = yield* isHeadProtected(pullRequest.headRef);

    return {
      number: pullRequest.number,
      state,
      author: readLogin(pullRequest.author),
      baseRefName: pullRequest.baseRefName,
      headRefName: pullRequest.headRefName,
      headRefOid: pullRequest.headRefOid,
      isCrossRepository: pullRequest.isCrossRepository,
      isHeadProtected: isProtected,
    };
  });

const parseOpenPullRequests = (
  output: string,
): Result.Result<RepositoryPullRequests, GhResponseError> =>
  Result.gen(function* () {
    const { data } = yield* decodeOpenPullRequests(output);
    const { defaultBranchRef, pullRequests } = data.repository;
    const nodes = yield* readFirstPage(pullRequests, 'pullRequests');
    const openPullRequests = yield* Result.all(nodes.map(toSummary));

    return { defaultBranch: defaultBranchRef.name, openPullRequests };
  });

const parsePullRequestSummary = (
  output: string,
): Result.Result<PullRequestSummary, GhResponseError> =>
  Result.flatMap(decodePullRequestSummary(output), ({ data }) =>
    toSummary(data.repository.pullRequest),
  );

export const readOpenPullRequests: GhRead<RepositoryPullRequests> = runAndParse(
  ['api', 'graphql', ...repositoryOfGh, '-f', `query=${openPullRequestsQuery}`],
  parseOpenPullRequests,
);

export const readPullRequestSummary = (number: number): GhRead<PullRequestSummary> =>
  runAndParse(
    [
      'api',
      'graphql',
      ...repositoryOfGh,
      '-F',
      `number=${number}`,
      '-f',
      `query=${pullRequestSummaryQuery}`,
    ],
    parsePullRequestSummary,
  );

export const readOpenPullRequestsSync = (runGh: RunGh): RepositoryPullRequests =>
  runOnRunGh(readOpenPullRequests, runGh);

export const readPullRequestSummarySync = (number: number, runGh: RunGh): PullRequestSummary =>
  runOnRunGh(readPullRequestSummary(number), runGh);
