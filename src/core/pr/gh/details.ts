import { Result, Schema } from 'effect';

import { toPullRequestState } from './pullRequest.ts';
import type { PullRequestState } from './pullRequest.ts';
import { nameRepository, repositoryOfGh } from './repository.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

export interface PullRequestDetails {
  // The repository of this read. Every later read of the run names it.
  repository: Repository;
  number: number;
  id: string;
  url: string;
  state: PullRequestState;
  isDraft: boolean;
  author: string | undefined;
  viewer: string;
  baseRefName: string;
  // The commit that the base branch points at. A pull request can outlive that branch.
  baseHead: string | undefined;
  headRefName: string;
  headRefOid: string;
  headRepositoryUrl: string | undefined;
  isCrossRepository: boolean;
  mergeable: string;
  body: string;
}

const detailsQuery = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    owner { login }
    name
    pullRequest(number: $number) {
      number
      id
      url
      state
      isDraft
      author { login }
      baseRefName
      baseRef { target { oid } }
      headRefName
      headRefOid
      headRepository { url }
      isCrossRepository
      mergeable
      body
    }
  }
}`;

// GitHub returns no author for a deleted account, no base ref for a deleted branch and no head
// repository for a deleted fork.
const detailsAnswer = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.Struct({ login: Schema.String }),
    repository: Schema.Struct({
      owner: Schema.Struct({ login: Schema.String }),
      name: Schema.String,
      pullRequest: Schema.Struct({
        number: Schema.Int,
        id: Schema.String,
        url: Schema.String,
        state: Schema.String,
        isDraft: Schema.Boolean,
        author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
        baseRefName: Schema.String,
        baseRef: Schema.NullOr(Schema.Struct({ target: Schema.Struct({ oid: Schema.String }) })),
        headRefName: Schema.String,
        headRefOid: Schema.String,
        headRepository: Schema.NullOr(Schema.Struct({ url: Schema.String })),
        isCrossRepository: Schema.Boolean,
        mergeable: Schema.String,
        body: Schema.String,
      }),
    }),
  }),
});

const decodeDetails = decodeGhResponse(detailsAnswer);

const askForDetails = (repositoryFields: string[], number: number): string[] => [
  'api',
  'graphql',
  ...repositoryFields,
  '-F',
  `number=${number}`,
  '-f',
  `query=${detailsQuery}`,
];

const parseDetails = (output: string): Result.Result<PullRequestDetails, GhResponseError> =>
  Result.gen(function* () {
    const { data } = yield* decodeDetails(output);
    const { repository } = data;
    const { pullRequest } = repository;
    const state = yield* toPullRequestState(pullRequest.state);

    return {
      repository: { owner: repository.owner.login, name: repository.name },
      number: pullRequest.number,
      id: pullRequest.id,
      url: pullRequest.url,
      state,
      isDraft: pullRequest.isDraft,
      author: pullRequest.author?.login,
      viewer: data.viewer.login,
      baseRefName: pullRequest.baseRefName,
      baseHead: pullRequest.baseRef?.target.oid,
      headRefName: pullRequest.headRefName,
      headRefOid: pullRequest.headRefOid,
      headRepositoryUrl: pullRequest.headRepository?.url,
      isCrossRepository: pullRequest.isCrossRepository,
      mergeable: pullRequest.mergeable,
      body: pullRequest.body,
    };
  });

// Without a repository, gh uses its own, which can change between two calls.
export const readPullRequestDetails = (
  number: number,
  repository?: Repository,
): GhRead<PullRequestDetails> => {
  const repositoryFields = repository === undefined ? repositoryOfGh : nameRepository(repository);

  return runAndParse(askForDetails(repositoryFields, number), parseDetails);
};
