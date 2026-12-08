import { Effect, Result, Schema } from 'effect';

import { Gh, hasGhExitStatus } from './process.ts';
import type { GhCommandError, RunGh } from './process.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse, runAndParseSync } from './response.ts';
import type { GhResponseError } from './response.ts';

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

// One attempt of a workflow run, or one job of it. Each read names the attempt, because without it
// GitHub answers for the latest attempt, which a rerun can change between two reads.
interface RunAttempt {
  runId: number;
  attempt: number;
}

interface JobAttempt {
  jobId: number;
  attempt: number;
}

export type FailedLog =
  | { outcome: 'read'; text: string }
  | { outcome: 'unavailable'; message: string };

type Read<Value> = Effect.Effect<Value, GhCommandError | GhResponseError, Gh>;

const nameApi = (repository: Repository): string =>
  `repos/${repository.owner}/${repository.name}/actions`;

const decodeJob = decodeGhResponse(
  Schema.Struct({ run_attempt: Schema.Finite, head_sha: Schema.String }),
);

const askForJob = (repository: Repository, jobId: number): string[] => [
  'api',
  `${nameApi(repository)}/jobs/${jobId}`,
];

const parseJob = (output: string): Result.Result<Job, GhResponseError> =>
  Result.map(decodeJob(output), (job) => ({ attempt: job.run_attempt, headSha: job.head_sha }));

export const readJob = (repository: Repository, jobId: number): Read<Job> =>
  runAndParse(askForJob(repository, jobId), parseJob);

export const readJobSync = (repository: Repository, jobId: number, runGh: RunGh): Job =>
  runAndParseSync(runGh, askForJob(repository, jobId), parseJob);

const decodeRun = decodeGhResponse(Schema.Struct({ run_attempt: Schema.Finite }));

const askForRun = (repository: Repository, runId: number): string[] => [
  'api',
  `${nameApi(repository)}/runs/${runId}`,
];

const parseLatestAttempt = (output: string): Result.Result<number, GhResponseError> =>
  Result.map(decodeRun(output), (run) => run.run_attempt);

// A rerun of a job starts a new attempt of its run.
export const readLatestAttempt = (repository: Repository, runId: number): Read<number> =>
  runAndParse(askForRun(repository, runId), parseLatestAttempt);

export const readLatestAttemptSync = (
  repository: Repository,
  runId: number,
  runGh: RunGh,
): number => runAndParseSync(runGh, askForRun(repository, runId), parseLatestAttempt);

const decodeRuns = decodeGhResponse(
  Schema.Struct({
    workflow_runs: Schema.Array(
      Schema.Struct({
        id: Schema.Finite,
        run_attempt: Schema.Finite,
        head_sha: Schema.String,
        html_url: Schema.String,
      }),
    ),
  }),
);

// GitHub lists the runs of a workflow from the newest to the oldest. With the method GET, gh sends
// each field in the query of the address and encodes it.
const askForLatestCompletedRun = (repository: Repository, filter: RunFilter): string[] => [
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
];

const parseLatestCompletedRun = (
  output: string,
): Result.Result<WorkflowRun | undefined, GhResponseError> =>
  Result.map(decodeRuns(output), ({ workflow_runs: [run] }) => {
    if (run === undefined) {
      return undefined;
    }

    return { id: run.id, attempt: run.run_attempt, headSha: run.head_sha, link: run.html_url };
  });

export const readLatestCompletedRun = (
  repository: Repository,
  filter: RunFilter,
): Read<WorkflowRun | undefined> =>
  runAndParse(askForLatestCompletedRun(repository, filter), parseLatestCompletedRun);

export const readLatestCompletedRunSync = (
  repository: Repository,
  filter: RunFilter,
  runGh: RunGh,
): WorkflowRun | undefined =>
  runAndParseSync(runGh, askForLatestCompletedRun(repository, filter), parseLatestCompletedRun);

// The conclusions of a failed job, as the REST API spells them.
const failedConclusions: ReadonlySet<string | undefined> = new Set([
  'failure',
  'timed_out',
  'action_required',
  'cancelled',
  'startup_failure',
  'stale',
]);

const runJobAnswer = Schema.Struct({
  id: Schema.Finite,
  name: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  html_url: Schema.String,
});

// What `gh api --paginate --slurp` prints: one entry per page of the answer.
const decodeRunJobPages = decodeGhResponse(
  Schema.Array(Schema.Struct({ jobs: Schema.Array(runJobAnswer) })),
);

const askForRunJobs = (repository: Repository, { runId, attempt }: RunAttempt): string[] => [
  'api',
  '--paginate',
  '--slurp',
  `${nameApi(repository)}/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
];

const toRunJob = (job: typeof runJobAnswer.Type): RunJob => {
  const conclusion = job.conclusion ?? undefined;

  return {
    id: job.id,
    name: job.name,
    conclusion,
    hasFailed: failedConclusions.has(conclusion),
    link: job.html_url,
  };
};

const parseRunJobs = (output: string): Result.Result<RunJob[], GhResponseError> =>
  Result.map(decodeRunJobPages(output), (pages) =>
    pages.flatMap((page) => page.jobs).map(toRunJob),
  );

// Reads the jobs of one attempt of a run. gh follows the pages of the answer to the end.
export const readRunJobs = (repository: Repository, attempt: RunAttempt): Read<RunJob[]> =>
  runAndParse(askForRunJobs(repository, attempt), parseRunJobs);

export const readRunJobsSync = (
  repository: Repository,
  attempt: RunAttempt,
  runGh: RunGh,
): RunJob[] => runAndParseSync(runGh, askForRunJobs(repository, attempt), parseRunJobs);

// gh prints the failed steps of a job that failed, timed out, needs action or did not start. For
// any other job, such as one that was cancelled, it prints nothing and exits 0.
const noFailedStepLog = 'gh printed no log of a failed step, as for a job that was cancelled';

const askForFailedLog = (repository: Repository, { jobId, attempt }: JobAttempt): string[] => [
  'run',
  'view',
  '--repo',
  `${repository.owner}/${repository.name}`,
  '--job',
  String(jobId),
  '--attempt',
  String(attempt),
  '--log-failed',
];

const parseFailedLog = (text: string): FailedLog => {
  if (text.trim() === '') {
    return { outcome: 'unavailable', message: noFailedStepLog };
  }

  return { outcome: 'read', text };
};

// gh exits with a status of its own when GitHub cannot serve the log, as for a job whose run still
// runs or whose log has expired. The log stays unknown, so the failure is an answer.
const answerFailure = (error: GhCommandError): FailedLog => ({
  outcome: 'unavailable',
  message: error.message,
});

export const readFailedLog = (
  repository: Repository,
  job: JobAttempt,
): Effect.Effect<FailedLog, GhCommandError, Gh> =>
  Effect.service(Gh).pipe(
    Effect.flatMap((gh) => gh.run(askForFailedLog(repository, job))),
    Effect.map(parseFailedLog),
    Effect.catchIf(hasGhExitStatus, (error) => Effect.succeed(answerFailure(error))),
  );

export const readFailedLogSync = (
  repository: Repository,
  job: JobAttempt,
  runGh: RunGh,
): FailedLog => {
  try {
    return parseFailedLog(runGh(askForFailedLog(repository, job)));
  } catch (error) {
    if (!hasGhExitStatus(error)) {
      throw error;
    }

    return answerFailure(error);
  }
};
