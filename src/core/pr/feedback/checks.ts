import { Effect, Schema } from 'effect';
import type { FileSystem } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import {
  readFailingChecks,
  readJob,
  readLatestAttempt,
  readLatestCompletedRun,
  readRunJobs,
} from '../gh/gh.ts';
import type {
  FailingCheck,
  Gh,
  GhCommandError,
  GhRead,
  GhResponseError,
  Repository,
  RunJob,
  WorkflowRun,
} from '../gh/gh.ts';
import { feedbackLogSchema, makeLogReader } from './log.ts';
import type { ReadLog } from './log.ts';
import { judgeRerun } from './rerun.ts';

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

type ReadBaseRunJobs = (check: ActionsFailingCheck) => GhRead<BaseRunJobs | undefined>;

type ReadRunAttempt = (runId: number) => GhRead<number>;

interface CheckReads {
  repository: Repository;
  readLog: ReadLog;
  readBaseRunJobs: ReadBaseRunJobs;
  readRunAttempt: ReadRunAttempt;
}

type CheckFailure = GhCommandError | GhResponseError | PlatformError;

type CheckServices = Gh | FileSystem.FileSystem;

const baseRunSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal('no-run') }),
  Schema.Struct({
    state: Schema.Literal('no-job'),
    runId: Schema.Int,
    attempt: Schema.Int,
    headSha: Schema.String,
    link: Schema.String,
  }),
  Schema.Struct({
    state: Schema.Literal('found'),
    runId: Schema.Int,
    jobId: Schema.Int,
    attempt: Schema.Int,
    headSha: Schema.String,
    link: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
    log: Schema.NullOr(feedbackLogSchema),
  }),
]);

type BaseRun = typeof baseRunSchema.Type;

const actionsCheckSchema = Schema.Struct({
  kind: Schema.Literal('actions'),
  name: Schema.String,
  link: Schema.NullOr(Schema.String),
  workflowId: Schema.Int,
  runId: Schema.Int,
  jobId: Schema.Int,
  attempt: Schema.Int,
  headSha: Schema.String,
  // Whether publish would start a rerun of the job.
  rerunnable: Schema.Boolean,
  event: Schema.String,
  log: feedbackLogSchema,
  base: baseRunSchema,
});

const otherCheckSchema = Schema.Struct({
  kind: Schema.Literal('other'),
  name: Schema.String,
  link: Schema.NullOr(Schema.String),
});

export const feedbackCheckSchema = Schema.Union([actionsCheckSchema, otherCheckSchema]);

export type FeedbackCheck = typeof feedbackCheckSchema.Type;

// A base branch never runs a workflow for a pull request. The push to it runs the same workflow.
const pullRequestEvents: ReadonlySet<string> = new Set(['pull_request', 'pull_request_target']);

const findBaseEvent = (event: string): string => (pullRequestEvents.has(event) ? 'push' : event);

// Reads the latest completed run of the check's workflow on the base branch's event, with its jobs.
// Checks of one workflow and event share this read, so they compare with one base run.
const makeBaseRunReader = (repository: Repository, baseRefName: string): ReadBaseRunJobs => {
  const readRuns = new Map<string, BaseRunJobs | undefined>();

  const readOnce = Effect.fn('readOnce')(function* (
    workflowId: number,
    event: string,
  ): Effect.fn.Return<BaseRunJobs | undefined, GhCommandError | GhResponseError, Gh> {
    const filter = { workflowId, branch: baseRefName, event };
    const run = yield* readLatestCompletedRun(repository, filter);

    if (run === undefined) {
      return undefined;
    }

    const jobs = yield* readRunJobs(repository, { runId: run.id, attempt: run.attempt });

    return { run, jobs };
  });

  return (check) =>
    Effect.suspend(() => {
      const event = findBaseEvent(check.event);
      const key = JSON.stringify([check.workflowId, event]);

      if (readRuns.has(key)) {
        return Effect.succeed(readRuns.get(key));
      }

      return readOnce(check.workflowId, event).pipe(
        Effect.tap((baseRunJobs) =>
          Effect.sync(() => {
            readRuns.set(key, baseRunJobs);
          }),
        ),
      );
    });
};

// Reads the latest attempt of a run once, because the jobs of one run share it.
const makeRunAttemptReader = (repository: Repository): ReadRunAttempt => {
  const attempts = new Map<number, number>();

  return (runId) =>
    Effect.suspend(() => {
      const known = attempts.get(runId);

      if (known !== undefined) {
        return Effect.succeed(known);
      }

      return readLatestAttempt(repository, runId).pipe(
        Effect.tap((attempt) =>
          Effect.sync(() => {
            attempts.set(runId, attempt);
          }),
        ),
      );
    });
};

const isRerunnable = Effect.fn('isRerunnable')(function* (
  runId: number,
  attempt: number,
  reads: CheckReads,
): Effect.fn.Return<boolean, GhCommandError | GhResponseError, Gh> {
  // A job past the first attempt is refused at any latest attempt, so its run needs no read.
  if (judgeRerun(attempt, attempt) === 'refused') {
    return false;
  }

  const latest = yield* reads.readRunAttempt(runId);

  return judgeRerun(attempt, latest) === 'allowed';
});

// Finds what the check does on the base branch: the job of the same name in the base run. A
// failure there with the same cause is not the pull request's to fix.
const readBaseRun = Effect.fn('readBaseRun')(function* (
  check: ActionsFailingCheck,
  reads: CheckReads,
): Effect.fn.Return<BaseRun, CheckFailure, CheckServices> {
  const baseRunJobs = yield* reads.readBaseRunJobs(check);

  if (baseRunJobs === undefined) {
    return { state: 'no-run' };
  }

  const { run, jobs } = baseRunJobs;
  const { attempt, headSha } = run;
  const job = jobs.find((candidate) => candidate.name === check.name);

  if (job === undefined) {
    return { state: 'no-job', runId: run.id, attempt, headSha, link: run.link };
  }

  const log = job.hasFailed ? yield* reads.readLog(job.id, attempt) : null;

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
});

const describeCheck = Effect.fn('describeCheck')(function* (
  check: FailingCheck,
  reads: CheckReads,
): Effect.fn.Return<FeedbackCheck, CheckFailure, CheckServices> {
  const link = check.link ?? null;

  if (check.kind === 'other') {
    return { kind: 'other', name: check.name, link };
  }

  const job = yield* readJob(reads.repository, check.jobId);
  const log = yield* reads.readLog(check.jobId, job.attempt);
  const base = yield* readBaseRun(check, reads);
  const rerunnable = yield* isRerunnable(check.runId, job.attempt, reads);

  return {
    kind: 'actions',
    name: check.name,
    link,
    workflowId: check.workflowId,
    runId: check.runId,
    jobId: check.jobId,
    attempt: job.attempt,
    headSha: job.headSha,
    rerunnable,
    event: check.event,
    log,
    base,
  };
});

// Writes the full failed logs to a new folder in `temporaryFolder`.
export const readFeedbackChecks = (
  pullRequest: CheckedPullRequest,
  temporaryFolder: string,
): Effect.Effect<FeedbackCheck[], CheckFailure, CheckServices> => {
  const { repository, baseRefName } = pullRequest;

  const reads = {
    repository,
    readLog: makeLogReader(repository, temporaryFolder),
    readBaseRunJobs: makeBaseRunReader(repository, baseRefName),
    readRunAttempt: makeRunAttemptReader(repository),
  };

  return readFailingChecks(pullRequest).pipe(
    Effect.flatMap((checks) => Effect.forEach(checks, (check) => describeCheck(check, reads))),
  );
};
