import type { RunGh } from '../gh/gh.ts';
import {
  readBoolean,
  readData,
  readNodes,
  readNumber,
  readOptionalRecord,
  readRecord,
  readString,
} from '../gh/ghJson.ts';
import type { JsonRecord } from '../gh/ghJson.ts';
import type { PullRequestSummary } from '../stack.ts';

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

// Every list asks for one page. `readNodes` refuses a list that has a second page.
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

const pullRequestStates = new Map<string, PullRequestSummary['state']>([
  ['OPEN', 'open'],
  ['MERGED', 'merged'],
  ['CLOSED', 'closed'],
]);

const readState = (node: JsonRecord): PullRequestSummary['state'] => {
  const reported = readString(node, 'state');
  const state = pullRequestStates.get(reported);

  if (state === undefined) {
    throw new Error(`gh returned an unknown pull request state: '${reported}'`);
  }

  return state;
};

// The login gh reads for a deleted account.
const deletedAuthor = 'ghost';

// GitHub returns no author for a deleted account and no head ref for a deleted branch.
const readAuthor = (node: JsonRecord): string => {
  const author = readOptionalRecord(node, 'author');

  return author === undefined ? deletedAuthor : readString(author, 'login');
};

// Rules that apply to every branch, such as required status checks, do not mark a shared base.
const lockingRuleTypes = new Set(['UPDATE', 'DELETION', 'NON_FAST_FORWARD']);

const isHeadProtected = (node: JsonRecord): boolean => {
  const headRef = readOptionalRecord(node, 'headRef');

  if (headRef === undefined) {
    return false;
  }

  const hasProtectionRule = readOptionalRecord(headRef, 'branchProtectionRule') !== undefined;
  const ruleTypes = readNodes(headRef, 'rules').map((rule) => readString(rule, 'type'));
  const hasLockingRule = ruleTypes.some((type) => lockingRuleTypes.has(type));

  return hasProtectionRule || hasLockingRule;
};

const readSummary = (node: JsonRecord): PullRequestSummary => ({
  number: readNumber(node, 'number'),
  state: readState(node),
  author: readAuthor(node),
  baseRefName: readString(node, 'baseRefName'),
  headRefName: readString(node, 'headRefName'),
  headRefOid: readString(node, 'headRefOid'),
  isCrossRepository: readBoolean(node, 'isCrossRepository'),
  isHeadProtected: isHeadProtected(node),
});

// gh fills `{owner}` and `{repo}` from the repository of the working directory, or from `GH_REPO`.
const runQuery = (runGh: RunGh, query: string, variables: string[]): JsonRecord => {
  const variableArguments = variables.flatMap((variable) => ['-F', variable]);

  const output = runGh([
    'api',
    'graphql',
    '-F',
    'owner={owner}',
    '-F',
    'name={repo}',
    ...variableArguments,
    '-f',
    `query=${query}`,
  ]);

  return readData(output);
};

export const readOpenPullRequests = (runGh: RunGh): RepositoryPullRequests => {
  const data = runQuery(runGh, openPullRequestsQuery, []);
  const repository = readRecord(data, 'repository');

  return {
    defaultBranch: readString(readRecord(repository, 'defaultBranchRef'), 'name'),
    openPullRequests: readNodes(repository, 'pullRequests').map(readSummary),
  };
};

export const readPullRequestSummary = (number: number, runGh: RunGh): PullRequestSummary => {
  const data = runQuery(runGh, pullRequestSummaryQuery, [`number=${String(number)}`]);
  const repository = readRecord(data, 'repository');

  return readSummary(readRecord(repository, 'pullRequest'));
};
