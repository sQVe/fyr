import { Result, Schema } from 'effect';

import { askForBranchPullRequests, parseBranchPullRequests } from './branchPullRequest.ts';
import { firstPageAnswer, readFirstPage } from './pages.ts';
import { repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, decodeGhValue, failResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

interface StackPlace {
  number: number;
  position: number;
  size: number;
  baseRefName: string;
}

export interface BranchPullRequest {
  number: number;
  baseRefName: string;
  // `owner/name` of the repository that holds the head, unless GitHub no longer has it.
  headRepository: string | undefined;
  stack: StackPlace | undefined;
  hasAutoMerge: boolean;
  isInMergeQueue: boolean;
}

export interface BranchRepository extends Repository {
  host: string;
}

export interface Branches {
  repository: BranchRepository;
  defaultBranch: string;
  pullRequests: BranchPullRequest[];
  parents: BranchPullRequest[];
}

const branchFields = `pageInfo { hasNextPage }
      nodes {
        number
        baseRefName
        isCrossRepository
        headRepository { nameWithOwner }
        autoMergeRequest { enabledAt }
        mergeQueueEntry { id }
        stack { number size baseRefName }
        stackEntry { position }
      }`;

// Every list asks for one page. `readFirstPage` refuses a list that has a second page.
const branchesQuery = `query($owner: String!, $name: String!, $head: String!, $base: String!) {
  repository(owner: $owner, name: $name) {
    owner { login }
    name
    url
    defaultBranchRef { name }
    head: pullRequests(headRefName: $head, states: OPEN, first: 100) {
      ${branchFields}
    }
    base: pullRequests(headRefName: $base, states: OPEN, first: 100) {
      ${branchFields}
    }
  }
}`;

const pullRequestAnswer = Schema.Struct({
  number: Schema.Int,
  baseRefName: Schema.String,
  isCrossRepository: Schema.Boolean,
  headRepository: Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
  autoMergeRequest: Schema.NullOr(Schema.Struct({ enabledAt: Schema.NullOr(Schema.String) })),
  mergeQueueEntry: Schema.NullOr(Schema.Struct({ id: Schema.String })),
  stack: Schema.NullOr(
    Schema.Struct({ number: Schema.Int, size: Schema.Int, baseRefName: Schema.String }),
  ),
  stackEntry: Schema.NullOr(Schema.Struct({ position: Schema.Int })),
});

type PullRequestAnswer = typeof pullRequestAnswer.Type;

const decodeBranches = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        owner: Schema.Struct({ login: Schema.String }),
        name: Schema.String,
        url: Schema.URLFromString,
        defaultBranchRef: Schema.Struct({ name: Schema.String }),
        head: firstPageAnswer(pullRequestAnswer),
        base: Schema.Unknown,
      }),
    }),
  }),
);

const decodeBaseBranches = decodeGhValue(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        base: firstPageAnswer(pullRequestAnswer),
      }),
    }),
  }),
);

const toStackPlace = ({
  number,
  stack,
  stackEntry,
}: PullRequestAnswer): Result.Result<StackPlace | undefined, GhResponseError> => {
  if (stack === null) {
    return Result.succeed(undefined);
  }

  if (stackEntry === null) {
    return failResponse(
      `gh returned an unexpected response: #${number} is in a stack but has no stack entry`,
    );
  }

  return Result.succeed({
    number: stack.number,
    position: stackEntry.position,
    size: stack.size,
    baseRefName: stack.baseRefName,
  });
};

const toBranchPullRequest = (
  pullRequest: PullRequestAnswer,
): Result.Result<BranchPullRequest, GhResponseError> =>
  Result.map(toStackPlace(pullRequest), (stack) => ({
    number: pullRequest.number,
    baseRefName: pullRequest.baseRefName,
    headRepository: pullRequest.headRepository?.nameWithOwner,
    stack,
    hasAutoMerge: pullRequest.autoMergeRequest !== null,
    isInMergeQueue: pullRequest.mergeQueueEntry !== null,
  }));

// A fork's branch never joins this repository's stack.
const toParents = (
  pullRequests: readonly PullRequestAnswer[],
): Result.Result<BranchPullRequest[], GhResponseError> => {
  const own = pullRequests.filter((pullRequest) => !pullRequest.isCrossRepository);

  return Result.all(own.map(toBranchPullRequest));
};

// The default branch has no parent. The pull requests with it as head are left unread, so a second
// page of them is no failure.
const parseBranches = (output: string, base: string): Result.Result<Branches, GhResponseError> =>
  Result.gen(function* () {
    const { data } = yield* decodeBranches(output);
    const { repository } = data;
    const defaultBranch = repository.defaultBranchRef.name;
    const heads = yield* readFirstPage(repository.head, 'head');
    const pullRequests = yield* Result.all(heads.map(toBranchPullRequest));
    const isDefaultBase = base === defaultBranch;

    const bases = isDefaultBase
      ? []
      : yield* Result.flatMap(
          decodeBaseBranches({ data: { repository: { base: repository.base } } }),
          (decoded) => readFirstPage(decoded.data.repository.base, 'base'),
        );

    const parents = yield* toParents(bases);

    return {
      repository: {
        host: repository.url.hostname,
        owner: repository.owner.login,
        name: repository.name,
      },
      defaultBranch,
      pullRequests,
      parents,
    };
  });

// `-f` passes each branch as text, so gh neither reads a file for a leading `@` nor turns a name
// into a number.
export const readBranches = (head: string, base: string): GhRead<Branches> =>
  runAndParse(
    [
      'api',
      'graphql',
      ...repositoryOfGh,
      '-f',
      `head=${head}`,
      '-f',
      `base=${base}`,
      '-f',
      `query=${branchesQuery}`,
    ],
    (output) => parseBranches(output, base),
  );

export const readOpenHeads = (branch: string): GhRead<number[]> =>
  runAndParse(
    askForBranchPullRequests(repositoryOfGh, ['-f', `branch=${branch}`]),
    parseBranchPullRequests,
  );
