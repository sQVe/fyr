type JsonRecord = Record<string, unknown>;

export const head = '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0';
export const earlierHead = '797565e351dcc50585fee100a9d982a0b05eb786';

export const connection = (nodes: unknown[], hasNextPage = false): JsonRecord => ({
  pageInfo: { hasNextPage },
  nodes,
});

export const checkRun = (
  name: string,
  status: string,
  conclusion: string | null,
  isRequired = false,
): JsonRecord => ({ __typename: 'CheckRun', name, status, conclusion, isRequired });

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
  parameters: { requiredStatusChecks: contexts.map((context) => ({ context })) },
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
      checkRun('Check', 'COMPLETED', 'SUCCESS', true),
      checkRun('review / OCR review', 'COMPLETED', 'SUCCESS', true),
      checkRun('Dependency review', 'COMPLETED', 'FAILURE'),
    ]),
  },
};

// What `gh api graphql` prints for a pull request that is ready, with `changes` laid over it.
export const makePullRequestResponse = (changes: JsonRecord = {}): string =>
  JSON.stringify({ data: { repository: { pullRequest: { ...readyPullRequest, ...changes } } } });
