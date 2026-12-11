type JsonRecord = Record<string, unknown>;

export const head = '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0';
export const earlierHead = '797565e351dcc50585fee100a9d982a0b05eb786';
export const baseHead = '49cce5088bc52b8af7befa26f04732c99fab4472';

export const baseTarget = { oid: baseHead };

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
  id: `review-${login}-${state}-${String(commit)}`,
  state,
  body: '',
  author: { __typename: typeName, login },
  commit: commit === null ? null : { oid: commit },
});

export const comment = (id: string, login: string | null): JsonRecord => ({
  id,
  author: login === null ? null : { login },
});

// A comment in a thread, as part of the review `reviewId` when one is named.
export const threadComment = (
  id: string,
  login: string | null,
  replyTo: string | null,
  reviewId: string | null = null,
): JsonRecord => ({
  ...comment(id, login),
  replyTo: replyTo === null ? null : { id: replyTo },
  pullRequestReview: reviewId === null ? null : { id: reviewId },
});

export const thread = (isResolved: boolean, comments: JsonRecord[] = []): JsonRecord => ({
  isResolved,
  comments: { nodes: comments },
});

export const reviewRequest = (typeName: string, login: string): JsonRecord => ({
  requestedReviewer: { __typename: typeName, login },
});

export const requiredChecksRule = (...contexts: string[]): JsonRecord => ({
  parameters: {
    strictRequiredStatusChecksPolicy: false,
    requiredStatusChecks: contexts.map((context) => ({ context, integrationId: null })),
  },
});

export const upToDateRule: JsonRecord = {
  parameters: {
    strictRequiredStatusChecksPolicy: true,
    requiredStatusChecks: [{ context: 'Check', integrationId: null }],
  },
};

export const protectedCheck = (context: string, appId: number | null = null): JsonRecord => ({
  context,
  app: appId === null ? null : { databaseId: appId },
});

export const protection = (requiredStatusChecks: unknown, isStrict = false): JsonRecord => ({
  requiresStrictStatusChecks: isStrict,
  requiredStatusChecks,
});

export const appChecksRule = (integrationId: number, ...contexts: string[]): JsonRecord => ({
  parameters: {
    strictRequiredStatusChecksPolicy: false,
    requiredStatusChecks: contexts.map((context) => ({ context, integrationId })),
  },
});

export const pullRequestUrl = 'https://github.com/sQVe/fyr/pull/30';

export const repository = { owner: 'sQVe', name: 'fyr' };

export const makeRepositoryResponse = (): string =>
  JSON.stringify({
    data: { repository: { owner: { login: repository.owner }, name: repository.name } },
  });

// Says whether gh is asked which repository it uses: the one call that names neither a pull
// request nor a branch and leaves the repository to gh.
export const isRepositoryLookup = (ghArguments: string[]): boolean => {
  const leavesRepositoryToGh = ghArguments.includes('owner={owner}');
  const namesTarget = ghArguments.some((argument) => /^(?:number|branch)=/u.test(argument));

  return leavesRepositoryToGh && !namesTarget;
};

export const pullRequestId = 'PR_kwDOWDyK-M6exAmple';

const readyPullRequest = {
  id: pullRequestId,
  url: pullRequestUrl,
  state: 'OPEN',
  author: { login: 'sQVe' },
  headRefOid: head,
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  baseRef: {
    target: baseTarget,
    branchProtectionRule: null,
    rules: connection([
      { parameters: {} },
      requiredChecksRule('Check', 'review / OCR review'),
      { parameters: null },
    ]),
  },
  files: { nodes: [{ path: 'src/cli.ts' }, { path: 'docs/development.md' }] },
  comments: { nodes: [] },
  reviewThreads: connection([thread(true)]),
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

const headNode = (node: JsonRecord): JsonRecord => ({
  id: 'PR_1',
  url: 'https://github.com/sQVe/fyr/pull/1',
  title: 'feat: read',
  body: '',
  isDraft: false,
  author: { login: 'sQVe' },
  baseRefName: 'main',
  headRepository: { nameWithOwner: 'sQVe/fyr' },
  isCrossRepository: false,
  ...node,
});

// What `gh api graphql` prints for the open pull requests that have one branch as their head. Each
// node needs only the fields that a test is about.
export const makeHeadsAnswer = (nodes: JsonRecord[], hasNextPage = false): string => {
  const pullRequests = connection(nodes.map(headNode), hasNextPage);
  const url = 'https://github.com/sQVe/fyr';
  const answered = { nameWithOwner: 'sQVe/fyr', url, pullRequests };

  return JSON.stringify({ data: { viewer: { login: 'sQVe' }, repository: answered } });
};

// Fork pull requests come first, as nothing promises that the repository's own come first.
export const makeBranchResponse = (ownNumbers: number[], forkNumbers: number[] = []): string => {
  const nodes = [
    ...forkNumbers.map((number) => ({ number, isCrossRepository: true })),
    ...ownNumbers.map((number) => ({ number, isCrossRepository: false })),
  ];

  return makeHeadsAnswer(nodes);
};

// What `gh api graphql` prints for a pull request that is ready, with `changes` laid over it. The
// signed-in user is `viewer`, who is also the author unless `changes` names another.
export const makePullRequestResponse = (changes: JsonRecord = {}, viewer = 'sQVe'): string =>
  JSON.stringify({
    data: {
      viewer: { login: viewer },
      repository: { pullRequest: { ...readyPullRequest, ...changes } },
    },
  });
