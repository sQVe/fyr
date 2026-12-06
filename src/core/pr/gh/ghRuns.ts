import {
  readNumber,
  readOptionalString,
  readRecordList,
  readResponse,
  readResponsePages,
  readString,
} from './ghJson.ts';
import type { JsonRecord } from './ghJson.ts';
import { GhExitError } from './ghProcess.ts';
import type { RunGh } from './ghProcess.ts';
import type { Repository } from './ghRepository.ts';

interface Job {
  attempt: number;
  headSha: string;
}

export interface WorkflowRun {
  id: number;
  attempt: number;
  headSha: string;
  link: string;
}

interface RunFilter {
  workflowId: number;
  branch: string;
  event: string;
}

export interface RunJob {
  id: number;
  name: string;
  conclusion: string | undefined;
  // Whether the job ended as a failure, by the rule that `fyr pr status` uses for a check run.
  hasFailed: boolean;
  link: string;
}

export type FailedLog =
  | { outcome: 'read'; text: string }
  | { outcome: 'unavailable'; message: string };

const nameApi = (repository: Repository): string =>
  `repos/${repository.owner}/${repository.name}/actions`;

export const readJob = (repository: Repository, jobId: number, runGh: RunGh): Job => {
  const output = runGh(['api', `${nameApi(repository)}/jobs/${jobId}`]);
  const job = readResponse(output);

  return {
    attempt: readNumber(job, 'run_attempt'),
    headSha: readString(job, 'head_sha'),
  };
};

// GitHub lists the runs of a workflow from the newest to the oldest. With the method GET, gh sends
// each field in the query of the address and encodes it.
export const readLatestCompletedRun = (
  repository: Repository,
  filter: RunFilter,
  runGh: RunGh,
): WorkflowRun | undefined => {
  const output = runGh([
    'api',
    '--method',
    'GET',
    `${nameApi(repository)}/workflows/${filter.workflowId}/runs`,
    '-f',
    `branch=${filter.branch}`,
    '-f',
    `event=${filter.event}`,
    '-f',
    'status=completed',
    '-F',
    'per_page=1',
  ]);

  const [run] = readRecordList(readResponse(output), 'workflow_runs');

  if (run === undefined) {
    return undefined;
  }

  return {
    id: readNumber(run, 'id'),
    attempt: readNumber(run, 'run_attempt'),
    headSha: readString(run, 'head_sha'),
    link: readString(run, 'html_url'),
  };
};

// The conclusions of a failed job, as the REST API spells them.
const failedConclusions: ReadonlySet<string | undefined> = new Set([
  'failure',
  'timed_out',
  'action_required',
  'cancelled',
  'startup_failure',
  'stale',
]);

const readRunJob = (job: JsonRecord): RunJob => {
  const conclusion = readOptionalString(job, 'conclusion');

  return {
    id: readNumber(job, 'id'),
    name: readString(job, 'name'),
    conclusion,
    hasFailed: failedConclusions.has(conclusion),
    link: readString(job, 'html_url'),
  };
};

// Reads the jobs of the latest attempt of a run. gh follows the pages of the answer to the end.
export const readRunJobs = (repository: Repository, runId: number, runGh: RunGh): RunJob[] => {
  const path = `${nameApi(repository)}/runs/${runId}/jobs?per_page=100`;
  const output = runGh(['api', '--paginate', '--slurp', path]);

  return readResponsePages(output)
    .flatMap((page) => readRecordList(page, 'jobs'))
    .map(readRunJob);
};

// gh exits with a status of its own when GitHub cannot serve the log, as for a job whose run still
// runs or whose log has expired. The log stays unknown, so the failure is an answer.
export const readFailedLog = (repository: Repository, jobId: number, runGh: RunGh): FailedLog => {
  const address = `${repository.owner}/${repository.name}`;

  try {
    const text = runGh(['run', 'view', '--repo', address, '--job', String(jobId), '--log-failed']);

    return { outcome: 'read', text };
  } catch (error) {
    const hasExitStatus = error instanceof GhExitError && error.exitStatus !== null;

    if (!hasExitStatus) {
      throw error;
    }

    return { outcome: 'unavailable', message: error.message };
  }
};
