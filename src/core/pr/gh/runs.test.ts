import { describe, expect, test } from 'vitest';

import {
  makeJobResponse,
  makeRunJobsResponse,
  makeRunsResponse,
  runJob,
  workflowRun,
} from '../../../../tests/feedbackResponse.ts';
import { baseHead, head, repository } from '../../../../tests/pullRequestResponse.ts';
import {
  GhCommandError,
  readFailedLog,
  readJob,
  readLatestAttempt,
  readLatestCompletedRun,
  readRunJobs,
} from './gh.ts';

describe('readJob', () => {
  test('reads the attempt and the head of a job', () => {
    const calls: string[][] = [];

    const job = readJob(repository, 146_144_666_842, (ghArguments) => {
      calls.push(ghArguments);

      return makeJobResponse();
    });

    expect({ calls, job }).toEqual({
      calls: [['api', 'repos/sQVe/fyr/actions/jobs/146144666842']],
      job: { attempt: 2, headSha: head },
    });
  });
});

describe('readLatestAttempt', () => {
  test('reads the number of the latest attempt of a run', () => {
    const calls: string[][] = [];

    const attempt = readLatestAttempt(repository, 47_669_376_169, (ghArguments) => {
      calls.push(ghArguments);

      return JSON.stringify(workflowRun(47_669_376_169, { run_attempt: 3 }));
    });

    expect({ calls, attempt }).toEqual({
      calls: [['api', 'repos/sQVe/fyr/actions/runs/47669376169']],
      attempt: 3,
    });
  });
});

describe('readLatestCompletedRun', () => {
  const filter = { workflowId: 438_032_750, branch: 'release/1.x', event: 'push' };

  test('asks for the newest completed run of the workflow on the branch and event', () => {
    const calls: string[][] = [];

    const run = readLatestCompletedRun(repository, filter, (ghArguments) => {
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
    const run = readLatestCompletedRun(repository, filter, () => makeRunsResponse([]));

    expect(run).toBeUndefined();
  });
});

describe('readRunJobs', () => {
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
    const jobs = readRunJobs(repository, { runId: 47, attempt: 2 }, () =>
      makeRunJobsResponse([[runJob(1, 'Check', conclusion)]]),
    );

    expect(jobs.map((job) => job.hasFailed)).toEqual([hasFailed]);
  });

  test('reads the jobs of every page of a run', () => {
    const calls: string[][] = [];

    const jobs = readRunJobs(repository, { runId: 47, attempt: 2 }, (ghArguments) => {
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
    expect(() => readRunJobs(repository, { runId: 47, attempt: 2 }, () => '{"jobs":[]}')).toThrow(
      'gh returned an unexpected response: the response is not a list of objects',
    );
  });
});

describe('readFailedLog', () => {
  test('reads the log of the failed steps of a job', () => {
    const calls: string[][] = [];

    const log = readFailedLog(repository, { jobId: 146_144_666_842, attempt: 2 }, (ghArguments) => {
      calls.push(ghArguments);

      return 'Check\tTest\tfirst line\nCheck\tTest\tsecond line\n';
    });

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
    const log = readFailedLog(repository, { jobId: 7, attempt: 2 }, () => {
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
    const log = readFailedLog(repository, { jobId: 7, attempt: 2 }, () => text);

    expect(log).toEqual({
      outcome: 'unavailable',
      message: 'gh printed no log of a failed step, as for a job that was cancelled',
    });
  });

  test('passes on the error when gh could not run', () => {
    const failure = new Error('gh could not start: spawnSync gh ENOENT');

    expect(() =>
      readFailedLog(repository, { jobId: 7, attempt: 2 }, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });

  test('passes on the error when gh ended without an exit status', () => {
    const failure = new GhCommandError({ message: 'gh exited with status null', exitStatus: null });

    expect(() =>
      readFailedLog(repository, { jobId: 7, attempt: 2 }, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });
});
