import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import {
  makeJobResponse,
  makeRunJobsResponse,
  makeRunsResponse,
  runJob,
  workflowRun,
} from '../../../../tests/feedbackResponse.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { baseHead, head, repository } from '../../../../tests/pullRequestResponse.ts';
import type { Gh } from './process.ts';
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

describe('readJobSync', () => {
  test('reads the attempt and the head of a job', () => {
    const calls: string[][] = [];

    const job = readJobSync(repository, 146_144_666_842, (ghArguments) => {
      calls.push(ghArguments);

      return makeJobResponse();
    });

    expect({ calls, job }).toEqual({
      calls: [['api', 'repos/sQVe/fyr/actions/jobs/146144666842']],
      job: { attempt: 2, headSha: head },
    });
  });
});

describe('readLatestAttemptSync', () => {
  test('reads the number of the latest attempt of a run', () => {
    const calls: string[][] = [];

    const attempt = readLatestAttemptSync(repository, 47_669_376_169, (ghArguments) => {
      calls.push(ghArguments);

      return JSON.stringify(workflowRun(47_669_376_169, { run_attempt: 3 }));
    });

    expect({ calls, attempt }).toEqual({
      calls: [['api', 'repos/sQVe/fyr/actions/runs/47669376169']],
      attempt: 3,
    });
  });
});

describe('readLatestCompletedRunSync', () => {
  const filter = { workflowId: 438_032_750, branch: 'release/1.x', event: 'push' };

  test('asks for the newest completed run of the workflow on the branch and event', () => {
    const calls: string[][] = [];

    const run = readLatestCompletedRunSync(repository, filter, (ghArguments) => {
      calls.push(ghArguments);

      return makeRunsResponse([workflowRun(47, { run_attempt: 3 })]);
    });

    expect({ calls, run }).toEqual({
      calls: [
        [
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
        ],
      ],
      run: {
        id: 47,
        attempt: 3,
        headSha: baseHead,
        link: 'https://github.com/sQVe/fyr/actions/runs/47',
      },
    });
  });

  test('reads no run when the workflow has none on the branch and event', () => {
    const run = readLatestCompletedRunSync(repository, filter, () => makeRunsResponse([]));

    expect(run).toBeUndefined();
  });
});

describe('readRunJobsSync', () => {
  test.each([
    ['failure', true],
    ['timed_out', true],
    ['action_required', true],
    ['cancelled', true],
    ['startup_failure', true],
    ['stale', true],
    ['success', false],
    ['skipped', false],
    ['neutral', false],
    [null, false],
  ])('says whether a job that ended as %s failed', (conclusion, hasFailed) => {
    const jobs = readRunJobsSync(repository, { runId: 47, attempt: 2 }, () =>
      makeRunJobsResponse([[runJob(1, 'Check', conclusion)]]),
    );

    expect(jobs.map((job) => job.hasFailed)).toEqual([hasFailed]);
  });

  test('reads the jobs of every page of a run', () => {
    const calls: string[][] = [];

    const jobs = readRunJobsSync(repository, { runId: 47, attempt: 2 }, (ghArguments) => {
      calls.push(ghArguments);

      return makeRunJobsResponse([
        [runJob(1, 'Check', 'failure')],
        [runJob(2, 'Lint', 'success'), runJob(3, 'Deploy', null)],
      ]);
    });

    expect({ calls, jobs }).toEqual({
      calls: [
        [
          'api',
          '--paginate',
          '--slurp',
          'repos/sQVe/fyr/actions/runs/47/attempts/2/jobs?per_page=100',
        ],
      ],
      jobs: [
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
  });

  test('refuses an answer that is no list of pages', () => {
    expect(() =>
      readRunJobsSync(repository, { runId: 47, attempt: 2 }, () => '{"jobs":[]}'),
    ).toThrow(
      new GhResponseError({ message: 'gh returned an unexpected response: Expected array' }),
    );
  });
});

describe('readFailedLogSync', () => {
  test('reads the log of the failed steps of a job', () => {
    const calls: string[][] = [];

    const log = readFailedLogSync(
      repository,
      { jobId: 146_144_666_842, attempt: 2 },
      (ghArguments) => {
        calls.push(ghArguments);

        return 'Check\tTest\tfirst line\nCheck\tTest\tsecond line\n';
      },
    );

    expect({ calls, log }).toEqual({
      calls: [
        [
          'run',
          'view',
          '--repo',
          'sQVe/fyr',
          '--job',
          '146144666842',
          '--attempt',
          '2',
          '--log-failed',
        ],
      ],
      log: { outcome: 'read', text: 'Check\tTest\tfirst line\nCheck\tTest\tsecond line\n' },
    });
  });

  test('reports the log as unavailable with the message of gh when gh refuses', () => {
    const log = readFailedLogSync(repository, { jobId: 7, attempt: 2 }, () => {
      throw new GhCommandError({
        message: 'run 47 is still in progress; logs will be available later',
        exitStatus: 1,
      });
    });

    expect(log).toEqual({
      outcome: 'unavailable',
      message: 'run 47 is still in progress; logs will be available later',
    });
  });

  test.each(['', '\n'])('reports an empty log %j as unavailable', (text) => {
    const log = readFailedLogSync(repository, { jobId: 7, attempt: 2 }, () => text);

    expect(log).toEqual({
      outcome: 'unavailable',
      message: 'gh printed no log of a failed step, as for a job that was cancelled',
    });
  });

  test('passes on the error when gh could not run', () => {
    const failure = new Error('gh could not start: spawnSync gh ENOENT');

    expect(() =>
      readFailedLogSync(repository, { jobId: 7, attempt: 2 }, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });

  test('passes on the error when gh ended without an exit status', () => {
    const failure = new GhCommandError({ message: 'gh exited with status null', exitStatus: null });

    expect(() =>
      readFailedLogSync(repository, { jobId: 7, attempt: 2 }, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });
});

// Runs `read` on the Gh service and records the calls it makes.
const recordCalls = <Value, Failure>(
  read: Effect.Effect<Value, Failure, Gh>,
  output: string,
): Effect.Effect<{ calls: string[][]; value: Value }, Failure> => {
  const calls: string[][] = [];

  const recording = read.pipe(
    withGh((ghArguments) => {
      calls.push(ghArguments);

      return output;
    }),
  );

  return recording.pipe(Effect.map((value) => ({ calls, value })));
};

describe('the readers of workflow runs on the Gh service', () => {
  it.effect('read a job as the synchronous read does', () =>
    Effect.gen(function* () {
      const recorded = yield* recordCalls(readJob(repository, 146_144_666_842), makeJobResponse());

      expect(recorded).toEqual({
        calls: [['api', 'repos/sQVe/fyr/actions/jobs/146144666842']],
        value: readJobSync(repository, 146_144_666_842, () => makeJobResponse()),
      });
    }),
  );

  it.effect('read the latest attempt of a run as the synchronous read does', () =>
    Effect.gen(function* () {
      const output = JSON.stringify(workflowRun(47, { run_attempt: 3 }));
      const recorded = yield* recordCalls(readLatestAttempt(repository, 47), output);

      expect(recorded).toEqual({
        calls: [['api', 'repos/sQVe/fyr/actions/runs/47']],
        value: 3,
      });
    }),
  );

  it.effect('read the latest completed run as the synchronous read does', () =>
    Effect.gen(function* () {
      const filter = { workflowId: 438_032_750, branch: 'release/1.x', event: 'push' };
      const output = makeRunsResponse([workflowRun(47, { run_attempt: 3 })]);
      const recorded = yield* recordCalls(readLatestCompletedRun(repository, filter), output);
      const calls: string[][] = [];

      const value = readLatestCompletedRunSync(repository, filter, (ghArguments) => {
        calls.push(ghArguments);

        return output;
      });

      expect(recorded).toEqual({ calls, value });
    }),
  );

  it.effect('read the jobs of a run as the synchronous read does', () =>
    Effect.gen(function* () {
      const attempt = { runId: 47, attempt: 2 };

      const output = makeRunJobsResponse([
        [runJob(1, 'Check', 'failure'), runJob(2, 'Lint', null)],
      ]);

      const recorded = yield* recordCalls(readRunJobs(repository, attempt), output);
      const calls: string[][] = [];

      const value = readRunJobsSync(repository, attempt, (ghArguments) => {
        calls.push(ghArguments);

        return output;
      });

      expect(recorded).toEqual({ calls, value });
    }),
  );

  it.effect('fail on a job without its attempt', () =>
    Effect.gen(function* () {
      const output = makeJobResponse({ run_attempt: '2' });
      const reading = readJob(repository, 7).pipe(withGh(() => output));
      const failure = yield* failureFields(reading);
      const message = 'gh returned an unexpected response at run_attempt: Expected number';

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );

  it.effect('read a failed log as the synchronous read does', () =>
    Effect.gen(function* () {
      const job = { jobId: 146_144_666_842, attempt: 2 };
      const output = 'Check\tTest\tfirst line\n';
      const recorded = yield* recordCalls(readFailedLog(repository, job), output);
      const calls: string[][] = [];

      const value = readFailedLogSync(repository, job, (ghArguments) => {
        calls.push(ghArguments);

        return output;
      });

      expect(recorded).toEqual({ calls, value });
    }),
  );

  it.effect('read a log that gh refuses as unavailable', () =>
    Effect.gen(function* () {
      const message = 'run 47 is still in progress; logs will be available later';

      const log = yield* readFailedLog(repository, { jobId: 7, attempt: 2 }).pipe(
        withGh(() => {
          throw new GhCommandError({ message, exitStatus: 1 });
        }),
      );

      expect(log).toEqual({ outcome: 'unavailable', message });
    }),
  );

  it.effect('fail on a log read that gh did not run to the end', () =>
    Effect.gen(function* () {
      const gone = new GhCommandError({ message: 'gh could not start', exitStatus: null });

      const reading = readFailedLog(repository, { jobId: 7, attempt: 2 }).pipe(
        withGh(() => {
          throw gone;
        }),
      );

      const failure = yield* failureFields(reading);

      expect(failure).toEqual(errorFields(gone));
    }),
  );
});
