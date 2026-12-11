import { Result, Schema } from 'effect';

import { firstPageAnswer, readFirstPage } from './pages.ts';
import { repositoryOfGh } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

export interface HeadPullRequest {
  number: number;
  id: string;
  url: string;
  title: string;
  body: string;
  isDraft: boolean;
  author: string | undefined;
  baseRefName: string;
  // `owner/name` of the repository that holds the head, unless GitHub no longer has it.
  headRepository: string | undefined;
  // Whether a fork holds the head.
  isCrossRepository: boolean;
}

export interface HeadPullRequests {
  // The repository that gh uses, as `owner/name`, and its URL.
  nameWithOwner: string;
  repositoryUrl: string;
  viewer: string;
  pullRequests: HeadPullRequest[];
}

const headPullRequestsQuery = `query($owner: String!, $name: String!, $branch: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    url
    pullRequests(headRefName: $branch, states: OPEN, first: 100) {
      pageInfo { hasNextPage }
      nodes {
        number
        id
        url
        title
        body
        isDraft
        author { login }
        baseRefName
        headRepository { nameWithOwner }
        isCrossRepository
      }
    }
  }
}`;

// GitHub returns no author for a deleted account and no head repository for a deleted fork.
const pullRequestAnswer = Schema.Struct({
  number: Schema.Int,
  id: Schema.String,
  url: Schema.String,
  title: Schema.String,
  body: Schema.String,
  isDraft: Schema.Boolean,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  baseRefName: Schema.String,
  headRepository: Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
  isCrossRepository: Schema.Boolean,
});

const decodeHeadPullRequests = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      viewer: Schema.Struct({ login: Schema.String }),
      repository: Schema.Struct({
        nameWithOwner: Schema.String,
        url: Schema.String,
        pullRequests: firstPageAnswer(pullRequestAnswer),
      }),
    }),
  }),
);

const toHeadPullRequest = (pullRequest: typeof pullRequestAnswer.Type): HeadPullRequest => {
  const { number, id, url, title, body, isDraft, baseRefName, isCrossRepository } = pullRequest;

  return {
    number,
    id,
    url,
    title,
    body,
    isDraft,
    baseRefName,
    isCrossRepository,
    author: pullRequest.author?.login,
    headRepository: pullRequest.headRepository?.nameWithOwner,
  };
};

const parseHeadPullRequests = (output: string): Result.Result<HeadPullRequests, GhResponseError> =>
  Result.gen(function* () {
    const { data } = yield* decodeHeadPullRequests(output);
    const { repository } = data;
    const pullRequests = yield* readFirstPage(repository.pullRequests, 'pullRequests');

    return {
      nameWithOwner: repository.nameWithOwner,
      repositoryUrl: repository.url,
      viewer: data.viewer.login,
      pullRequests: pullRequests.map(toHeadPullRequest),
    };
  });

// Every open pull request whose head branch has the name, also one from a fork.
export const readPullRequestsOfBranch = (
  repositoryFields: string[],
  branchFields: string[],
): GhRead<HeadPullRequests> =>
  runAndParse(
    [
      'api',
      'graphql',
      ...repositoryFields,
      ...branchFields,
      '-f',
      `query=${headPullRequestsQuery}`,
    ],
    parseHeadPullRequests,
  );

// `-f` passes the branch as text, so gh neither reads a file for a leading `@` nor turns a name into
// a number.
export const readHeadPullRequests = (branch: string): GhRead<HeadPullRequests> =>
  readPullRequestsOfBranch(repositoryOfGh, ['-f', `branch=${branch}`]);
