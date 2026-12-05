import { connection } from './pullRequestResponse.ts';

type JsonRecord = Record<string, unknown>;

export const rulesConnection = (types: string[]): JsonRecord =>
  connection(types.map((type) => ({ type })));

export const pullRequestNode = (number: number, changes: JsonRecord = {}): JsonRecord => ({
  number,
  state: 'OPEN',
  author: { login: 'owner' },
  baseRefName: 'main',
  headRefName: `branch-${String(number)}`,
  headRefOid: `oid${String(number)}`,
  isCrossRepository: false,
  headRef: { branchProtectionRule: null, rules: rulesConnection([]) },
  ...changes,
});

export const makeOpenPullRequestsResponse = (
  nodes: JsonRecord[],
  hasNextPage = false,
  defaultBranch = 'main',
): string =>
  JSON.stringify({
    data: {
      repository: {
        defaultBranchRef: { name: defaultBranch },
        pullRequests: connection(nodes, hasNextPage),
      },
    },
  });

export const makeSummaryResponse = (pullRequest: JsonRecord): string =>
  JSON.stringify({ data: { repository: { pullRequest } } });
