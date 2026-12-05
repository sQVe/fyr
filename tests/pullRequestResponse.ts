type JsonRecord = Record<string, unknown>;

export const head = '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0';
export const earlierHead = '797565e351dcc50585fee100a9d982a0b05eb786';

export const connection = (nodes: unknown[], hasNextPage = false): JsonRecord => ({
  pageInfo: { hasNextPage },
  nodes,
});

export const actionsAppId = 15_368;

export const checkRun = (
  name: string,
  status: string,
  conclusion: string | null,
  changes: JsonRecord = {},
): JsonRecord => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  isRequired: false,
  databaseId: 144_982_139_985,
  checkSuite: { app: { databaseId: actionsAppId } },
  ...changes,
});

export const statusContext = (context: string, state: string, isRequired = false): JsonRecord => ({
  __typename: 'StatusContext',
  context,
  state,
  isRequired,
});

export const review = (
  typeName: string,
  login: string,
  state: string,
  commit: string | null,
): JsonRecord => ({
  state,
  author: { __typename: typeName, login },
  commit: commit === null ? null : { oid: commit },
});

export const reviewRequest = (typeName: string, login: string): JsonRecord => ({
  requestedReviewer: { __typename: typeName, login },
});

export const requiredChecksRule = (...contexts: string[]): JsonRecord => ({
  parameters: {
    requiredStatusChecks: contexts.map((context) => ({ context, integrationId: null })),
  },
});

export const protectedCheck = (context: string, appId: number | null = null): JsonRecord => ({
  context,
  app: appId === null ? null : { databaseId: appId },
});

export const appChecksRule = (integrationId: number, ...contexts: string[]): JsonRecord => ({
  parameters: {
    requiredStatusChecks: contexts.map((context) => ({ context, integrationId })),
  },
});

const readyPullRequest = {
  headRefOid: head,
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  baseRef: {
    branchProtectionRule: null,
    rules: connection([
      { parameters: {} },
      requiredChecksRule('Check', 'review / OCR review'),
      { parameters: null },
    ]),
  },
  reviewThreads: connection([{ isResolved: true }]),
  reviews: connection([
    review('Bot', 'copilot-pull-request-reviewer', 'COMMENTED', head),
    review('User', 'sQVe', 'COMMENTED', head),
  ]),
  reviewRequests: connection([]),
  latestOpinionatedReviews: connection([]),
  statusCheckRollup: {
    contexts: connection([
      checkRun('Check', 'COMPLETED', 'SUCCESS', { isRequired: true }),
      checkRun('review / OCR review', 'COMPLETED', 'SUCCESS', { isRequired: true }),
      checkRun('Dependency review', 'COMPLETED', 'FAILURE'),
    ]),
  },
};

// What `gh api graphql` prints for the open pull requests that have one branch as their head.
// Fork pull requests come first, as nothing promises that the repository's own come first.
export const makeBranchResponse = (ownNumbers: number[], forkNumbers: number[] = []): string => {
  const nodes = [
    ...forkNumbers.map((number) => ({ number, isCrossRepository: true })),
    ...ownNumbers.map((number) => ({ number, isCrossRepository: false })),
  ];

  return JSON.stringify({ data: { repository: { pullRequests: connection(nodes) } } });
};

// What `gh api graphql` prints for a pull request that is ready, with `changes` laid over it.
export const makePullRequestResponse = (changes: JsonRecord = {}): string =>
  JSON.stringify({ data: { repository: { pullRequest: { ...readyPullRequest, ...changes } } } });
