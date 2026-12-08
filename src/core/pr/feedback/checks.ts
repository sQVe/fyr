import {
  readFailingChecksSync,
  readJobSync,
  readLatestCompletedRunSync,
  readRunJobsSync,
} from '../gh/gh.ts';
import type { FailingCheck, Repository, RunGh, RunJob, WorkflowRun } from '../gh/gh.ts';
import { makeLogReader } from './log.ts';
import type { FeedbackLog, LogEffects, ReadLog } from './log.ts';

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

type ActionsFailingCheck = Extract<FailingCheck, { kind: 'actions' }>;

interface BaseRunJobs {
  run: WorkflowRun;
  jobs: RunJob[];
}

type ReadBaseRunJobs = (check: ActionsFailingCheck) => BaseRunJobs | undefined;

interface CheckReads {
  repository: Repository;
  readLog: ReadLog;
  readBaseRunJobs: ReadBaseRunJobs;
  runGh: RunGh;
}

// A base branch never runs a workflow for a pull request. The push to it runs the same workflow.
const pullRequestEvents: ReadonlySet<string> = new Set(['pull_request', 'pull_request_target']);

const findBaseEvent = (event: string): string => (pullRequestEvents.has(event) ? 'push' : event);

// Reads the latest completed run of the check's workflow on the base branch's event, with its jobs.
// Checks of one workflow and event share this read, so they compare with one base run.
const makeBaseRunReader = (
  repository: Repository,
  baseRefName: string,
  runGh: RunGh,
): ReadBaseRunJobs => {
  const readRuns = new Map<string, BaseRunJobs | undefined>();

  const readOnce = (workflowId: number, event: string): BaseRunJobs | undefined => {
    const filter = { workflowId, branch: baseRefName, event };
    const run = readLatestCompletedRunSync(repository, filter, runGh);

    if (run === undefined) {
      return undefined;
    }

    return {
      run,
      jobs: readRunJobsSync(repository, { runId: run.id, attempt: run.attempt }, runGh),
    };
  };

  return (check) => {
    const event = findBaseEvent(check.event);
    const key = JSON.stringify([check.workflowId, event]);

    if (!readRuns.has(key)) {
      readRuns.set(key, readOnce(check.workflowId, event));
    }

    return readRuns.get(key);
  };
};

// Finds what the check does on the base branch: the job of the same name in the base run. A
// failure there with the same cause is not the pull request's to fix.
const readBaseRun = (check: ActionsFailingCheck, reads: CheckReads): BaseRun => {
  const baseRunJobs = reads.readBaseRunJobs(check);

  if (baseRunJobs === undefined) {
    return { state: 'no-run' };
  }

  const { run, jobs } = baseRunJobs;
  const { attempt, headSha } = run;
  const job = jobs.find((candidate) => candidate.name === check.name);

  if (job === undefined) {
    return { state: 'no-job', runId: run.id, attempt, headSha, link: run.link };
  }

  const log = job.hasFailed ? reads.readLog(job.id, attempt) : null;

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

  const job = readJobSync(reads.repository, check.jobId, reads.runGh);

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
    log: reads.readLog(check.jobId, job.attempt),
    base: readBaseRun(check, reads),
  };
};

export const readFeedbackChecks = (
  pullRequest: CheckedPullRequest,
  effects: LogEffects,
): FeedbackCheck[] => {
  const { repository, baseRefName } = pullRequest;
  const { runGh } = effects;

  const reads = {
    repository,
    readLog: makeLogReader(repository, effects),
    readBaseRunJobs: makeBaseRunReader(repository, baseRefName, runGh),
    runGh,
  };

  return readFailingChecksSync(pullRequest, runGh).map((check) => describeCheck(check, reads));
};
