type JsonRecord = Record<string, unknown>;

// A page of a list that is read to its end. `endCursor` names the next page when there is one.
export const page = (nodes: unknown[], endCursor: string | null = null): JsonRecord => ({
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  nodes,
});

export const account = (login: string): JsonRecord => ({ __typename: 'User', login });

export const bot = (login: string): JsonRecord => ({ __typename: 'Bot', login });

export const reviewComment = (id: string, author: JsonRecord | null): JsonRecord => ({
  id,
  author,
  body: `Body of ${id}`,
  createdAt: '2026-12-06T07:53:15Z',
  lastEditedAt: null,
});

export const reviewThread = (
  id: string,
  comments: JsonRecord,
  changes: JsonRecord = {},
): JsonRecord => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: 'src/cli.ts',
  line: 12,
  comments,
  ...changes,
});

export const makeThreadsResponse = (reviewThreads: JsonRecord): string =>
  JSON.stringify({ data: { repository: { pullRequest: { reviewThreads } } } });

export const makeThreadCommentsResponse = (comments: JsonRecord): string =>
  JSON.stringify({ data: { node: { comments } } });

export const reviewSummary = (id: string, author: JsonRecord | null, body: string): JsonRecord => ({
  id,
  author,
  state: 'COMMENTED',
  body,
  lastEditedAt: null,
});

export const conversationComment = (id: string, author: JsonRecord | null): JsonRecord => ({
  id,
  author,
  body: `Body of ${id}`,
  lastEditedAt: null,
});

// What `gh api graphql` prints for one list of a pull request, under the name GitHub gives it.
export const makeListResponse = (listName: string, list: JsonRecord): string =>
  JSON.stringify({ data: { repository: { pullRequest: { [listName]: list } } } });

export const ciWorkflowId = 438_032_750;

// A check run of a job in a GitHub Actions workflow run. The job has the ID of the check run.
export const actionsCheckRun = (
  name: string,
  conclusion: string | null,
  changes: JsonRecord = {},
): JsonRecord => {
  const jobId = 146_144_666_842;
  const runId = 47_669_376_169;

  return {
    __typename: 'CheckRun',
    name,
    status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion,
    databaseId: jobId,
    detailsUrl: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/${jobId}`,
    checkSuite: {
      app: { databaseId: 15_368 },
      workflowRun: {
        databaseId: runId,
        event: 'pull_request',
        workflow: { databaseId: ciWorkflowId },
      },
    },
    ...changes,
  };
};

// A check run that an app other than GitHub Actions reports.
export const appCheckRun = (name: string, conclusion: string | null): JsonRecord =>
  actionsCheckRun(name, conclusion, {
    databaseId: 900,
    detailsUrl: `https://checks.example/${name}`,
    checkSuite: { app: { databaseId: 77 }, workflowRun: null },
  });

export const commitStatus = (context: string, state: string): JsonRecord => ({
  __typename: 'StatusContext',
  context,
  state,
  targetUrl: `https://status.example/${context}`,
});

export const makeChecksResponse = (contexts: JsonRecord | null): string => {
  const statusCheckRollup = contexts === null ? null : { contexts };

  return JSON.stringify({ data: { repository: { pullRequest: { statusCheckRollup } } } });
};

// What the REST API prints for one job of a workflow run.
export const makeJobResponse = (changes: JsonRecord = {}): string =>
  JSON.stringify({
    id: 146_144_666_842,
    run_id: 47_669_376_169,
    run_attempt: 2,
    head_sha: '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0',
    name: 'Check',
    ...changes,
  });

export const workflowRun = (id: number, changes: JsonRecord = {}): JsonRecord => ({
  id,
  run_attempt: 1,
  head_sha: '49cce5088bc52b8af7befa26f04732c99fab4472',
  html_url: `https://github.com/sQVe/fyr/actions/runs/${id}`,
  ...changes,
});

export const makeRunsResponse = (runs: JsonRecord[]): string =>
  JSON.stringify({ total_count: runs.length, workflow_runs: runs });

export const runJob = (id: number, name: string, conclusion: string | null): JsonRecord => ({
  id,
  name,
  conclusion,
  html_url: `https://github.com/sQVe/fyr/actions/runs/1/job/${id}`,
});

// What `gh api --paginate --slurp` prints for the jobs of a run: one entry per page.
export const makeRunJobsResponse = (pages: JsonRecord[][]): string =>
  JSON.stringify(pages.map((jobs) => ({ total_count: pages.flat().length, jobs })));

// What `gh api graphql` prints for the details of an open pull request, with `changes` laid over
// it. The signed-in user is also the author unless `changes` names another.
export const makeDetailsResponse = (changes: JsonRecord = {}): string =>
  JSON.stringify({
    data: {
      viewer: { login: 'sQVe' },
      repository: {
        owner: { login: 'sQVe' },
        name: 'fyr',
        pullRequest: {
          number: 30,
          id: 'PR_kwDOWDyK-M6exAmple',
          url: 'https://github.com/sQVe/fyr/pull/30',
          state: 'OPEN',
          isDraft: false,
          author: { login: 'sQVe' },
          baseRefName: 'main',
          baseRef: { target: { oid: '49cce5088bc52b8af7befa26f04732c99fab4472' } },
          headRefName: 'feat/read',
          headRefOid: '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0',
          headRepository: { url: 'https://github.com/sQVe/fyr' },
          isCrossRepository: false,
          mergeable: 'MERGEABLE',
          body: 'Adds the read.',
          ...changes,
        },
      },
    },
  });
