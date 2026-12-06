import {
  readNumber,
  readOptionalNumber,
  readOptionalRecord,
  readOptionalString,
  readRecord,
  readString,
} from './ghJson.ts';
import type { JsonRecord } from './ghJson.ts';
import { readPullRequestNodes } from './ghPages.ts';
import type { PullRequestTarget } from './ghPages.ts';
import type { RunGh } from './ghProcess.ts';

interface OtherCheck {
  kind: 'other';
  name: string;
  link: string | undefined;
}

// A check run of a job in a GitHub Actions workflow run. The job has the ID of its check run.
interface ActionsCheck {
  kind: 'actions';
  name: string;
  link: string | undefined;
  workflowId: number;
  runId: number;
  jobId: number;
  event: string;
}

export type FailingCheck = OtherCheck | ActionsCheck;

interface WorkflowRun {
  workflowId: number;
  runId: number;
  event: string;
}

interface ReportedRun {
  kind: 'run';
  name: string;
  link: string | undefined;
  isFailing: boolean;
  checkRunId: number;
  appId: number | undefined;
  workflowRun: WorkflowRun | undefined;
}

interface ReportedStatus {
  kind: 'status';
  name: string;
  link: string | undefined;
  isFailing: boolean;
}

type ReportedCheck = ReportedRun | ReportedStatus;

const checksQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      statusCheckRollup {
        contexts(first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            __typename
            ... on CheckRun {
              name
              status
              conclusion
              databaseId
              detailsUrl
              checkSuite {
                app { databaseId }
                workflowRun { databaseId event workflow { databaseId } }
              }
            }
            ... on StatusContext {
              context
              state
              targetUrl
            }
          }
        }
      }
    }
  }
}`;

// The results that `gh pr checks` puts in its buckets `fail` and `cancel`.
const failingConclusions: ReadonlySet<string | undefined> = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'CANCELLED',
]);

const failingStatusStates: ReadonlySet<string> = new Set(['ERROR', 'FAILURE']);

const readWorkflowRun = (checkSuite: JsonRecord): WorkflowRun | undefined => {
  const workflowRun = readOptionalRecord(checkSuite, 'workflowRun');

  if (workflowRun === undefined) {
    return undefined;
  }

  return {
    workflowId: readNumber(readRecord(workflowRun, 'workflow'), 'databaseId'),
    runId: readNumber(workflowRun, 'databaseId'),
    event: readString(workflowRun, 'event'),
  };
};

const readCheckRun = (node: JsonRecord): ReportedRun => {
  const checkSuite = readRecord(node, 'checkSuite');
  const app = readOptionalRecord(checkSuite, 'app');

  return {
    kind: 'run',
    name: readString(node, 'name'),
    link: readOptionalString(node, 'detailsUrl'),
    isFailing: failingConclusions.has(readOptionalString(node, 'conclusion')),
    checkRunId: readNumber(node, 'databaseId'),
    appId: app === undefined ? undefined : readOptionalNumber(app, 'databaseId'),
    workflowRun: readWorkflowRun(checkSuite),
  };
};

const readCommitStatus = (node: JsonRecord): ReportedStatus => ({
  kind: 'status',
  name: readString(node, 'context'),
  link: readOptionalString(node, 'targetUrl'),
  isFailing: failingStatusStates.has(readString(node, 'state')),
});

const readCheck = (node: JsonRecord): ReportedCheck => {
  const kind = readString(node, '__typename');

  if (kind === 'CheckRun') {
    return readCheckRun(node);
  }

  if (kind === 'StatusContext') {
    return readCommitStatus(node);
  }

  throw new Error(`gh returned an unknown kind of check: '${kind}'`);
};

const nameRun = (run: ReportedRun): string => {
  const { workflowId, event } = run.workflowRun ?? {};

  return JSON.stringify([run.name, run.appId, workflowId, event]);
};

// A rerun leaves the earlier run of the check on the head, and the later run has the higher ID. Two
// workflows, two events and two apps can each report a check of one name, and each of those counts.
const keepLatestRuns = (checks: ReportedCheck[]): ReportedCheck[] => {
  const latestIds = new Map<string, number>();

  for (const run of checks.filter((check) => check.kind === 'run')) {
    const key = nameRun(run);
    const latestId = Math.max(run.checkRunId, latestIds.get(key) ?? 0);

    latestIds.set(key, latestId);
  }

  return checks.filter(
    (check) => check.kind === 'status' || latestIds.get(nameRun(check)) === check.checkRunId,
  );
};

const describeCheck = (check: ReportedCheck): FailingCheck => {
  const { name, link } = check;
  const workflowRun = check.kind === 'run' ? check.workflowRun : undefined;

  if (check.kind === 'status' || workflowRun === undefined) {
    return { kind: 'other', name, link };
  }

  return { kind: 'actions', name, link, ...workflowRun, jobId: check.checkRunId };
};

const noChecks = { pageInfo: { hasNextPage: false }, nodes: [] };

// GitHub has no rollup for a head that no check has reported on.
const pickContexts = (pullRequest: JsonRecord): JsonRecord => {
  const rollup = readOptionalRecord(pullRequest, 'statusCheckRollup');

  return rollup === undefined ? noChecks : readRecord(rollup, 'contexts');
};

export const readFailingChecks = (target: PullRequestTarget, runGh: RunGh): FailingCheck[] => {
  const checks = readPullRequestNodes(target, checksQuery, pickContexts, runGh).map(readCheck);

  return keepLatestRuns(checks)
    .filter((check) => check.isFailing)
    .map(describeCheck);
};
