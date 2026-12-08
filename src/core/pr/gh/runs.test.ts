import { it } from '@effect/vitest';
import { Effect, Exit, Result } from 'effect';
import { describe, expect, test } from 'vitest';

import {
  makeJobResponse,
  makeRunJobsResponse,
  makeRunsResponse,
  runJob,
  workflowRun,
} from '../../../../tests/feedbackResponse.ts';
import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { baseHead, head, repository } from '../../../../tests/pullRequestResponse.ts';
import type { Gh, RunGh } from './process.ts';
import { GhCommandError } from './process.ts';
import { GhResponseError } from './response.ts';
import {
  readFailedLog,
  readFailedLogSync,
  readJob,
  readJobSync,
  readLatestAttempt,
  readLatestAttemptSync,
  readLatestCompletedRun,
  readLatestCompletedRunSync,
  readRunJobs,
  readRunJobsSync,
} from './runs.ts';

const filter = { workflowId: 438_032_750, branch: 'release/1.x', event: 'push' };

const jobCall = ['api', 'repos/sQVe/fyr/actions/jobs/146144666842'];

const latestAttemptCall = ['api', 'repos/sQVe/fyr/actions/runs/47669376169'];

const latestCompletedRunCall = [
  'api',
  '--method',
  'GET',
  'repos/sQVe/fyr/actions/workflows/438032750/runs',
  '-f',
  'branch=release/1.x',
  '-f',
  'event=push',
  '-f',
  'status=completed',
  '-F',
  'per_page=1',
];

const runJobsCall = [
  'api',
  '--paginate',
  '--slurp',
  'repos/sQVe/fyr/actions/runs/47/attempts/2/jobs?per_page=100',
];

const failedLogCall = [
  'run',
  'view',
  '--repo',
  'sQVe/fyr',
  '--job',
  '146144666842',
  '--attempt',
  '2',
  '--log-failed',
];

const failedLog = 'Check\tTest\tfirst line\nCheck\tTest\tsecond line\n';

// Answers each call of gh with `output` and records the calls.
const answerWith = (output: string): { calls: string[][]; runGh: RunGh } => {
  const calls: string[][] = [];

  const runGh: RunGh = (ghArguments) => {
    calls.push(ghArguments);

    return output;
  };

  return { calls, runGh };
};

// Runs `read` on the Gh service and records the calls it makes.
const recordCalls = <Value, Failure>(
  read: Effect.Effect<Value, Failure, Gh>,
  output: string,
): Effect.Effect<{ calls: string[][]; value: Value }, Failure> => {
  const { calls, runGh } = answerWith(output);

  return read.pipe(
    withGh(runGh),
    Effect.map((value) => ({ calls, value })),
  );
};

const throwing =
  (error: unknown): RunGh =>
  () => {
    throw error;
  };

describe('readJob', () => {
  it.effect('reads the attempt and the head of a job', () =>
    Effect.gen(function* () {
      const recorded = yield* recordCalls(readJob(repository, 146_144_666_842), makeJobResponse());

      expect(recorded).toEqual({ calls: [jobCall], value: { attempt: 2, headSha: head } });
    }),
  );

  it.effect('fails on a job without its attempt', () =>
    Effect.gen(function* () {
      const output = makeJobResponse({ run_attempt: '2' });
      const reading = readJob(repository, 7).pipe(withGh(() => output));
      const failure = yield* failureOf(reading);
      const message = 'gh returned an unexpected response at run_attempt: Expected number';

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('readLatestAttempt', () => {
  it.effect('reads the number of the latest attempt of a run', () =>
    Effect.gen(function* () {
      const output = JSON.stringify(workflowRun(47_669_376_169, { run_attempt: 3 }));
      const recorded = yield* recordCalls(readLatestAttempt(repository, 47_669_376_169), output);

      expect(recorded).toEqual({ calls: [latestAttemptCall], value: 3 });
    }),
  );
});

describe('readLatestCompletedRun', () => {
  it.effect('asks for the newest completed run of the workflow on the branch and event', () =>
    Effect.gen(function* () {
      const output = makeRunsResponse([workflowRun(47, { run_attempt: 3 })]);
      const recorded = yield* recordCalls(readLatestCompletedRun(repository, filter), output);

      expect(recorded).toEqual({
        calls: [latestCompletedRunCall],
        value: {
          id: 47,
          attempt: 3,
          headSha: baseHead,
          link: 'https://github.com/sQVe/fyr/actions/runs/47',
        },
      });
    }),
  );

  it.effect('reads no run when the workflow has none on the branch and event', () =>
    Effect.gen(function* () {
      const reading = readLatestCompletedRun(repository, filter);
      const run = yield* reading.pipe(withGh(() => makeRunsResponse([])));

      expect(run).toBeUndefined();
    }),
  );
});

describe('readRunJobs', () => {
  it.effect.each([
    { conclusion: 'failure', hasFailed: true },
    { conclusion: 'timed_out', hasFailed: true },
    { conclusion: 'action_required', hasFailed: true },
    { conclusion: 'cancelled', hasFailed: true },
    { conclusion: 'startup_failure', hasFailed: true },
    { conclusion: 'stale', hasFailed: true },
    { conclusion: 'success', hasFailed: false },
    { conclusion: 'skipped', hasFailed: false },
    { conclusion: 'neutral', hasFailed: false },
    { conclusion: null, hasFailed: false },
  ])('says whether a job that ended as $conclusion failed', ({ conclusion, hasFailed }) =>
    Effect.gen(function* () {
      const output = makeRunJobsResponse([[runJob(1, 'Check', conclusion)]]);
      const reading = readRunJobs(repository, { runId: 47, attempt: 2 });
      const jobs = yield* reading.pipe(withGh(() => output));

      expect(jobs.map((job) => job.hasFailed)).toEqual([hasFailed]);
    }),
  );

  it.effect('reads the jobs of every page of a run', () =>
    Effect.gen(function* () {
      const output = makeRunJobsResponse([
        [runJob(1, 'Check', 'failure')],
        [runJob(2, 'Lint', 'success'), runJob(3, 'Deploy', null)],
      ]);

      const recorded = yield* recordCalls(
        readRunJobs(repository, { runId: 47, attempt: 2 }),
        output,
      );

      expect(recorded).toEqual({
        calls: [runJobsCall],
        value: [
          {
            id: 1,
            name: 'Check',
            conclusion: 'failure',
            hasFailed: true,
            link: 'https://github.com/sQVe/fyr/actions/runs/1/job/1',
          },
          {
            id: 2,
            name: 'Lint',
            conclusion: 'success',
            hasFailed: false,
            link: 'https://github.com/sQVe/fyr/actions/runs/1/job/2',
          },
          {
            id: 3,
            name: 'Deploy',
            conclusion: undefined,
            hasFailed: false,
            link: 'https://github.com/sQVe/fyr/actions/runs/1/job/3',
          },
        ],
      });
    }),
  );

  it.effect('fails on an answer that is no list of pages', () =>
    Effect.gen(function* () {
      const reading = readRunJobs(repository, { runId: 47, attempt: 2 });
      const failure = yield* failureOf(reading.pipe(withGh(() => '{"jobs":[]}')));

      expect(failure).toEqual(
        new GhResponseError({ message: 'gh returned an unexpected response: Expected array' }),
      );
    }),
  );
});

describe('readFailedLog', () => {
  it.effect('reads the log of the failed steps of a job', () =>
    Effect.gen(function* () {
      const job = { jobId: 146_144_666_842, attempt: 2 };
      const recorded = yield* recordCalls(readFailedLog(repository, job), failedLog);

      expect(recorded).toEqual({
        calls: [failedLogCall],
        value: { outcome: 'read', text: failedLog },
      });
    }),
  );

  it.effect('reports the log as unavailable with the message of gh when gh refuses', () =>
    Effect.gen(function* () {
      const message = 'run 47 is still in progress; logs will be available later';
      const refusal = new GhCommandError({ message, exitStatus: 1 });
      const reading = readFailedLog(repository, { jobId: 7, attempt: 2 });
      const log = yield* reading.pipe(withGh(throwing(refusal)));

      expect(log).toEqual({ outcome: 'unavailable', message });
    }),
  );

  it.effect.each(['', '\n'])('reports an empty log %j as unavailable', (text) =>
    Effect.gen(function* () {
      const reading = readFailedLog(repository, { jobId: 7, attempt: 2 });
      const log = yield* reading.pipe(withGh(() => text));

      expect(log).toEqual({
        outcome: 'unavailable',
        message: 'gh printed no log of a failed step, as for a job that was cancelled',
      });
    }),
  );

  it.effect('fails when gh ended without an exit status', () =>
    Effect.gen(function* () {
      const gone = new GhCommandError({ message: 'gh exited with status null', exitStatus: null });
      const reading = readFailedLog(repository, { jobId: 7, attempt: 2 });
      const failure = yield* failureOf(reading.pipe(withGh(throwing(gone))));

      expect(failure).toEqual(gone);
    }),
  );

  it.effect('dies on a throw that is no gh failure', () =>
    Effect.gen(function* () {
      const bug = new Error('gh could not start: spawnSync gh ENOENT');
      const reading = readFailedLog(repository, { jobId: 7, attempt: 2 });
      const exit = yield* Effect.exit(reading.pipe(withGh(throwing(bug))));

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }),
  );
});

describe('the synchronous readers of workflow runs', () => {
  test('readJobSync reads a job through runGh', () => {
    const { calls, runGh } = answerWith(makeJobResponse());
    const job = readJobSync(repository, 146_144_666_842, runGh);

    expect({ calls, job }).toEqual({ calls: [jobCall], job: { attempt: 2, headSha: head } });
  });

  test('readLatestAttemptSync reads the latest attempt through runGh', () => {
    const output = JSON.stringify(workflowRun(47_669_376_169, { run_attempt: 3 }));
    const { calls, runGh } = answerWith(output);
    const attempt = readLatestAttemptSync(repository, 47_669_376_169, runGh);

    expect({ calls, attempt }).toEqual({ calls: [latestAttemptCall], attempt: 3 });
  });

  test('readLatestCompletedRunSync reads the latest completed run through runGh', () => {
    const { calls, runGh } = answerWith(makeRunsResponse([workflowRun(47, { run_attempt: 3 })]));
    const run = readLatestCompletedRunSync(repository, filter, runGh);

    expect({ calls, id: run?.id }).toEqual({ calls: [latestCompletedRunCall], id: 47 });
  });

  test('readRunJobsSync reads the jobs through runGh', () => {
    const { calls, runGh } = answerWith(makeRunJobsResponse([[runJob(1, 'Check', 'failure')]]));
    const jobs = readRunJobsSync(repository, { runId: 47, attempt: 2 }, runGh);

    expect({ calls, ids: jobs.map((job) => job.id) }).toEqual({ calls: [runJobsCall], ids: [1] });
  });

  test('readFailedLogSync reads the log through runGh', () => {
    const { calls, runGh } = answerWith(failedLog);
    const log = readFailedLogSync(repository, { jobId: 146_144_666_842, attempt: 2 }, runGh);

    expect({ calls, log }).toEqual({
      calls: [failedLogCall],
      log: { outcome: 'read', text: failedLog },
    });
  });
});
