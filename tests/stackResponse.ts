import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { connection } from './pullRequestResponse.ts';

type JsonRecord = Record<string, unknown>;

interface AnswerOptions {
  // Receives the arguments of each gh call.
  calls?: string[][];
  // Makes the open list claim a second page.
  hasNextPage?: boolean;
}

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

export const readNumberArgument = (ghArguments: string[]): number | undefined => {
  const numberArgument = ghArguments.find((argument) => argument.startsWith('number='));

  return numberArgument === undefined ? undefined : Number(numberArgument.slice('number='.length));
};

// Answers a summary for each number query from `nodes`, and the open list for the other query.
export const answerPullRequests =
  (nodes: JsonRecord[], { calls = [], hasNextPage = false }: AnswerOptions = {}): RunGh =>
  (ghArguments) => {
    calls.push(ghArguments);

    const number = readNumberArgument(ghArguments);

    if (number === undefined) {
      const open = nodes.filter((node) => node['state'] === 'OPEN');

      return makeOpenPullRequestsResponse(open, hasNextPage);
    }

    const node = nodes.find((candidate) => candidate['number'] === number);

    if (node === undefined) {
      throw new Error(`the fixture holds no pull request ${String(number)}`);
    }

    return makeSummaryResponse(node);
  };
