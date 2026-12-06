import { readFailingChecks, readJob, readLatestCompletedRun, readRunJobs } from '../gh/gh.ts';
import type { FailingCheck, Repository, RunGh } from '../gh/gh.ts';
import { makeLogReader } from './feedbackLog.ts';
import type { FeedbackLog, LogEffects, ReadLog } from './feedbackLog.ts';

type BaseRun =
  | { state: 'no-run' }
  | { state: 'no-job'; runId: number; attempt: number; headSha: string; link: string }
  | {
      state: 'found';
      runId: number;
      jobId: number;
      attempt: number;
      headSha: string;
      link: string;
      conclusion: string | null;
      log: FeedbackLog | null;
    };

interface OtherCheck {
  kind: 'other';
  name: string;
  link: string | null;
}

interface ActionsCheck {
  kind: 'actions';
  name: string;
  link: string | null;
  workflowId: number;
  runId: number;
  jobId: number;
  attempt: number;
  headSha: string;
  event: string;
  log: FeedbackLog;
  base: BaseRun;
}

export type FeedbackCheck = OtherCheck | ActionsCheck;

interface CheckedPullRequest {
  repository: Repository;
  number: number;
  baseRefName: string;
}

interface CheckReads {
  repository: Repository;
  baseRefName: string;
  readLog: ReadLog;
  runGh: RunGh;
}

type ActionsFailingCheck = Extract<FailingCheck, { kind: 'actions' }>;

// The results of a job that leave a failed log to read, as the REST API spells them.
const failedConclusions: ReadonlySet<string | undefined> = new Set([
  'failure',
  'timed_out',
  'action_required',
  'cancelled',
]);

// A base branch never runs a workflow for a pull request. The push to it runs the same workflow.
const pullRequestEvents: ReadonlySet<string> = new Set(['pull_request', 'pull_request_target']);

const findBaseEvent = (event: string): string => (pullRequestEvents.has(event) ? 'push' : event);

// Finds what the check does on the base branch: the job of the same name in the latest completed
// run of the same workflow on the base branch's event. A failure there with the same cause is not
// the pull request's to fix.
const readBaseRun = (check: ActionsFailingCheck, reads: CheckReads): BaseRun => {
  const { repository, runGh } = reads;
  const event = findBaseEvent(check.event);
  const filter = { workflowId: check.workflowId, branch: reads.baseRefName, event };
  const run = readLatestCompletedRun(repository, filter, runGh);

  if (run === undefined) {
    return { state: 'no-run' };
  }

  const { attempt, headSha } = run;
  const jobs = readRunJobs(repository, run.id, runGh);
  const job = jobs.find((candidate) => candidate.name === check.name);

  if (job === undefined) {
    return { state: 'no-job', runId: run.id, attempt, headSha, link: run.link };
  }

  const log = failedConclusions.has(job.conclusion) ? reads.readLog(job.id) : null;

  return {
    state: 'found',
    runId: run.id,
    jobId: job.id,
    attempt,
    headSha,
    link: job.link,
    conclusion: job.conclusion ?? null,
    log,
  };
};

const describeCheck = (check: FailingCheck, reads: CheckReads): FeedbackCheck => {
  const link = check.link ?? null;

  if (check.kind === 'other') {
    return { kind: 'other', name: check.name, link };
  }

  const job = readJob(reads.repository, check.jobId, reads.runGh);

  return {
    kind: 'actions',
    name: check.name,
    link,
    workflowId: check.workflowId,
    runId: check.runId,
    jobId: check.jobId,
    attempt: job.attempt,
    headSha: job.headSha,
    event: check.event,
    log: reads.readLog(check.jobId),
    base: readBaseRun(check, reads),
  };
};

export const readFeedbackChecks = (
  pullRequest: CheckedPullRequest,
  effects: LogEffects,
): FeedbackCheck[] => {
  const { repository, baseRefName } = pullRequest;
  const { runGh } = effects;
  const reads = { repository, baseRefName, readLog: makeLogReader(repository, effects), runGh };

  return readFailingChecks(pullRequest, runGh).map((check) => describeCheck(check, reads));
};
