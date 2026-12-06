import { keepLatestRuns, readCheckRunState, readCommitStatusState } from './ghChecks.ts';
import type { RunIdentity } from './ghChecks.ts';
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

interface CheckRun {
  id: number;
  appId: number | undefined;
  workflowRun: WorkflowRun | undefined;
}

interface ReportedCheck {
  name: string;
  link: string | undefined;
  isFailing: boolean;
  // A commit status has no check run.
  checkRun: CheckRun | undefined;
}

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

const readCheckRun = (node: JsonRecord): ReportedCheck => {
  const checkSuite = readRecord(node, 'checkSuite');
  const app = readOptionalRecord(checkSuite, 'app');

  return {
    name: readString(node, 'name'),
    link: readOptionalString(node, 'detailsUrl'),
    isFailing: readCheckRunState(node) === 'failed',
    checkRun: {
      id: readNumber(node, 'databaseId'),
      appId: app === undefined ? undefined : readOptionalNumber(app, 'databaseId'),
      workflowRun: readWorkflowRun(checkSuite),
    },
  };
};

const readCommitStatus = (node: JsonRecord): ReportedCheck => ({
  name: readString(node, 'context'),
  link: readOptionalString(node, 'targetUrl'),
  isFailing: readCommitStatusState(node) === 'failed',
  checkRun: undefined,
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

// Two workflows, or one workflow on two events, can each report a check of one name, and a passing
// one must not hide a failing one.
const identifyRun = ({ name, checkRun }: ReportedCheck): RunIdentity | undefined => {
  if (checkRun === undefined) {
    return undefined;
  }

  const { workflowId, event } = checkRun.workflowRun ?? {};
  const source = JSON.stringify([workflowId, event]);

  return { name, appId: checkRun.appId, runId: checkRun.id, source };
};

const describeCheck = (check: ReportedCheck): FailingCheck => {
  const { name, link, checkRun } = check;

  if (checkRun?.workflowRun === undefined) {
    return { kind: 'other', name, link };
  }

  return { kind: 'actions', name, link, ...checkRun.workflowRun, jobId: checkRun.id };
};

const noChecks = { pageInfo: { hasNextPage: false }, nodes: [] };

// GitHub has no rollup for a head that no check has reported on.
const pickContexts = (pullRequest: JsonRecord): JsonRecord => {
  const rollup = readOptionalRecord(pullRequest, 'statusCheckRollup');

  return rollup === undefined ? noChecks : readRecord(rollup, 'contexts');
};

export const readFailingChecks = (target: PullRequestTarget, runGh: RunGh): FailingCheck[] => {
  const checks = readPullRequestNodes(target, checksQuery, pickContexts, runGh).map(readCheck);

  return keepLatestRuns(checks, identifyRun)
    .filter((check) => check.isFailing)
    .map(describeCheck);
};
