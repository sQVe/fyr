import {
  readBoolean,
  readData,
  readNumber,
  readOptionalRecord,
  readRecord,
  readString,
} from './ghJson.ts';
import type { RunGh } from './ghProcess.ts';
import { readPullRequestState } from './ghPullRequest.ts';
import type { PullRequestState } from './ghPullRequest.ts';
import { repositoryOfGh } from './ghRepository.ts';
import type { Repository } from './ghRepository.ts';

export interface PullRequestDetails {
  // The repository that gh used for this read. Every later read of the run names it.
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
export const readPullRequestDetails = (number: number, runGh: RunGh): PullRequestDetails => {
  const output = runGh([
    'api',
    'graphql',
    ...repositoryOfGh,
    '-F',
    `number=${number}`,
    '-f',
    `query=${detailsQuery}`,
  ]);

  const data = readData(output);
  const repository = readRecord(data, 'repository');
  const pullRequest = readRecord(repository, 'pullRequest');
  const author = readOptionalRecord(pullRequest, 'author');
  const baseRef = readOptionalRecord(pullRequest, 'baseRef');
  const headRepository = readOptionalRecord(pullRequest, 'headRepository');
  const baseTarget = baseRef === undefined ? undefined : readRecord(baseRef, 'target');

  return {
    repository: {
      owner: readString(readRecord(repository, 'owner'), 'login'),
      name: readString(repository, 'name'),
    },
    number: readNumber(pullRequest, 'number'),
    id: readString(pullRequest, 'id'),
    url: readString(pullRequest, 'url'),
    state: readPullRequestState(pullRequest),
    isDraft: readBoolean(pullRequest, 'isDraft'),
    author: author === undefined ? undefined : readString(author, 'login'),
    viewer: readString(readRecord(data, 'viewer'), 'login'),
    baseRefName: readString(pullRequest, 'baseRefName'),
    baseHead: baseTarget === undefined ? undefined : readString(baseTarget, 'oid'),
    headRefName: readString(pullRequest, 'headRefName'),
    headRefOid: readString(pullRequest, 'headRefOid'),
    headRepositoryUrl: headRepository === undefined ? undefined : readString(headRepository, 'url'),
    isCrossRepository: readBoolean(pullRequest, 'isCrossRepository'),
    mergeable: readString(pullRequest, 'mergeable'),
    body: readString(pullRequest, 'body'),
  };
};
