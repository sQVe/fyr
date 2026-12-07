import type { RunGh } from '../gh/gh.ts';
import {
  readBoolean,
  readData,
  readNodes,
  readNumber,
  readOptionalRecord,
  readRecord,
  readString,
} from '../gh/json.ts';
import type { JsonRecord } from '../gh/json.ts';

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

export interface Repository {
  host: string;
  owner: string;
  name: string;
}

export interface Branches {
  repository: Repository;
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

// Every list asks for one page. `readNodes` refuses a list that has a second page.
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

const headsQuery = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: OPEN, first: 100) {
      pageInfo { hasNextPage }
      nodes { number isCrossRepository }
    }
  }
}`;

// gh fills `{owner}` and `{repo}` from the repository of the working directory. `-f` passes each
// branch as text, so gh neither reads a file for a leading `@` nor turns a name into a number.
const runQuery = (runGh: RunGh, query: string, fields: string[]): JsonRecord => {
  const output = runGh([
    'api',
    'graphql',
    '-F',
    'owner={owner}',
    '-F',
    'name={repo}',
    ...fields.flatMap((field) => ['-f', field]),
    '-f',
    `query=${query}`,
  ]);

  return readRecord(readData(output), 'repository');
};

// A fork's branch never joins this repository's stack.
const readOwnNodes = (owner: JsonRecord, key: string): JsonRecord[] =>
  readNodes(owner, key).filter((node) => !readBoolean(node, 'isCrossRepository'));

const readStack = (node: JsonRecord): StackPlace | undefined => {
  const stack = readOptionalRecord(node, 'stack');

  if (stack === undefined) {
    return undefined;
  }

  const entry = readRecord(node, 'stackEntry');

  return {
    number: readNumber(stack, 'number'),
    position: readNumber(entry, 'position'),
    size: readNumber(stack, 'size'),
    baseRefName: readString(stack, 'baseRefName'),
  };
};

const readHeadRepository = (node: JsonRecord): string | undefined => {
  const repository = readOptionalRecord(node, 'headRepository');

  return repository === undefined ? undefined : readString(repository, 'nameWithOwner');
};

const readBranchPullRequest = (node: JsonRecord): BranchPullRequest => ({
  number: readNumber(node, 'number'),
  baseRefName: readString(node, 'baseRefName'),
  headRepository: readHeadRepository(node),
  stack: readStack(node),
  hasAutoMerge: readOptionalRecord(node, 'autoMergeRequest') !== undefined,
  isInMergeQueue: readOptionalRecord(node, 'mergeQueueEntry') !== undefined,
});

// The default branch has no parent. The pull requests with it as head are left unread, so a second
// page of them is no failure.
export const readBranches = (head: string, base: string, runGh: RunGh): Branches => {
  const repository = runQuery(runGh, branchesQuery, [`head=${head}`, `base=${base}`]);
  const owner = readRecord(repository, 'owner');
  const defaultBranch = readString(readRecord(repository, 'defaultBranchRef'), 'name');
  const isDefaultBase = base === defaultBranch;

  return {
    repository: {
      host: new URL(readString(repository, 'url')).hostname,
      owner: readString(owner, 'login'),
      name: readString(repository, 'name'),
    },
    defaultBranch,
    pullRequests: readNodes(repository, 'head').map(readBranchPullRequest),
    parents: isDefaultBase ? [] : readOwnNodes(repository, 'base').map(readBranchPullRequest),
  };
};

export const readOpenHeads = (branch: string, runGh: RunGh): number[] => {
  const repository = runQuery(runGh, headsQuery, [`branch=${branch}`]);

  return readOwnNodes(repository, 'pullRequests').map((node) => readNumber(node, 'number'));
};
