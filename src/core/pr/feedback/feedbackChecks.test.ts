import { describe, expect, test } from 'vitest';

import { isRunsCall, makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import {
  actionsCheckRun,
  appCheckRun,
  ciWorkflowId,
  commitStatus,
  makeRunsResponse,
  runJob,
  workflowRun,
} from '../../../../tests/feedbackResponse.ts';
import { baseHead, head, repository } from '../../../../tests/pullRequestResponse.ts';
import type { RunGh } from '../gh/gh.ts';
import { readFeedbackChecks } from './feedbackChecks.ts';

const jobId = 146_144_666_842;
const runId = 47_669_376_169;
const base = { repository, number: 30, baseRefName: 'release/1.x' };

const readChecks = (gitHub: FeedbackGitHub, calls: string[][] = []) =>
  readFeedbackChecks(base, {
    runGh: makeFeedbackGh(gitHub, calls),
    makeLogFolder: () => '/logs',
    writeFile: () => undefined,
  });

const failingCheck = { checks: [actionsCheckRun('Check', 'FAILURE')] };

const isJobsPath = (argument: string): boolean => argument.includes('/jobs?');

// The attempt of a log read follows `--attempt`; the attempt of a jobs read is in its path.
const isAttemptValue = (argument: string, index: number, ghArguments: string[]): boolean =>
  ghArguments[index - 1] === '--attempt' || isJobsPath(argument);

describe('readFeedbackChecks', () => {
  test('describes a failing check outside GitHub Actions by its name and link', () => {
    const checks = readChecks({
      checks: [
        appCheckRun('Scan', 'FAILURE'),
        { ...commitStatus('deploy', 'ERROR'), targetUrl: null },
      ],
    });

    expect(checks).toEqual([
      { kind: 'other', name: 'Scan', link: 'https://checks.example/Scan' },
      { kind: 'other', name: 'deploy', link: null },
    ]);
  });

  test('adds the run, the attempt, the head and the failed log to a GitHub Actions check', () => {
    const checks = readChecks({
      ...failingCheck,
      jobs: { [jobId]: { run_attempt: 2 } },
      logs: { [jobId]: 'Check\tTest\tAssertionError\n' },
    });

    expect(checks).toEqual([
      {
        kind: 'actions',
        name: 'Check',
        link: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/${jobId}`,
        workflowId: ciWorkflowId,
        runId,
        jobId,
        attempt: 2,
        headSha: head,
        event: 'pull_request',
        log: {
          state: 'available',
          tail: 'Check\tTest\tAssertionError',
          isCut: false,
          path: `/logs/job-${jobId}.log`,
        },
        base: { state: 'no-run' },
      },
    ]);
  });

  test('finds the job of the same name in the latest completed run of the base branch', () => {
    const calls: string[][] = [];

    const checks = readChecks(
      {
        ...failingCheck,
        baseRuns: [workflowRun(47, { run_attempt: 3 })],
        runJobs: { 47: [runJob(1, 'Lint', 'failure'), runJob(2, 'Check', 'success')] },
      },
      calls,
    );

    const runsCalls = calls.filter(isRunsCall);

    expect({ base: checks.map((check) => 'base' in check && check.base), runsCalls }).toEqual({
      base: [
        {
          state: 'found',
          runId: 47,
          jobId: 2,
          attempt: 3,
          headSha: baseHead,
          link: 'https://github.com/sQVe/fyr/actions/runs/1/job/2',
          conclusion: 'success',
          log: null,
        },
      ],
      runsCalls: [
        [
          'api',
          '--method',
          'GET',
          `repos/sQVe/fyr/actions/workflows/${ciWorkflowId}/runs`,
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
    });
  });

  test.each([
    ['pull_request', 'push'],
    ['pull_request_target', 'push'],
    ['merge_group', 'merge_group'],
  ])('reads the base runs of a %s check on the %s event', (event, baseEvent) => {
    const calls: string[][] = [];

    const checkSuite = {
      app: { databaseId: 15_368 },
      workflowRun: { databaseId: runId, event, workflow: { databaseId: ciWorkflowId } },
    };

    const checks = [actionsCheckRun('Check', 'FAILURE', { checkSuite })];

    readChecks({ checks, baseRuns: [workflowRun(47)], runJobs: { 47: [] } }, calls);

    const eventFilters = calls
      .filter(isRunsCall)
      .flatMap((call) => call.filter((argument) => argument.startsWith('event=')));

    expect(eventFilters).toEqual([`event=${baseEvent}`]);
  });

  test('reads each log and the base jobs from the attempt that the document names', () => {
    const calls: string[][] = [];

    readChecks(
      {
        ...failingCheck,
        jobs: { [jobId]: { run_attempt: 2 } },
        logs: { [jobId]: 'PR log', 3: 'Base log' },
        baseRuns: [workflowRun(47, { run_attempt: 4 })],
        runJobs: { 47: [runJob(3, 'Check', 'failure')] },
      },
      calls,
    );

    const reads = calls
      .filter((ghArguments) => ghArguments[0] === 'run' || ghArguments.some(isJobsPath))
      .map((ghArguments) => ghArguments.find(isAttemptValue));

    expect(reads).toEqual([
      '2',
      'repos/sQVe/fyr/actions/runs/47/attempts/4/jobs?per_page=100',
      '4',
    ]);
  });

  test('compares the failing checks of one workflow with one base run', () => {
    const calls: string[][] = [];

    const lint = actionsCheckRun('Lint', 'FAILURE', {
      databaseId: 2,
      detailsUrl: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/2`,
    });

    const answer = makeFeedbackGh(
      {
        checks: [actionsCheckRun('Check', 'FAILURE'), lint],
        runJobs: { 47: [runJob(3, 'Check', 'success'), runJob(4, 'Lint', 'success')] },
      },
      calls,
    );

    let runsReads = 0;

    // The base branch gets a newer completed run after the first read of its runs.
    const runGh: RunGh = (ghArguments) => {
      if (!isRunsCall(ghArguments)) {
        return answer(ghArguments);
      }

      runsReads += 1;

      const latestRunId = runsReads === 1 ? 47 : 48;

      return makeRunsResponse([workflowRun(latestRunId)]);
    };

    const checks = readFeedbackChecks(base, {
      runGh,
      makeLogFolder: () => '/logs',
      writeFile: () => undefined,
    });

    const baseRuns = checks.map(
      (check) => 'base' in check && 'runId' in check.base && check.base.runId,
    );

    const jobsPaths = calls.flatMap((call) => call.filter(isJobsPath));

    expect(baseRuns).toEqual([47, 47]);
    expect(jobsPaths).toEqual(['repos/sQVe/fyr/actions/runs/47/attempts/1/jobs?per_page=100']);
  });

  test('reads separate base runs for checks of the same workflow on different events', () => {
    const events: string[] = [];

    const lint = actionsCheckRun('Lint', 'FAILURE', {
      databaseId: 2,
      detailsUrl: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/2`,
      checkSuite: {
        app: { databaseId: 15_368 },
        workflowRun: {
          databaseId: runId,
          event: 'merge_group',
          workflow: { databaseId: ciWorkflowId },
        },
      },
    });

    const answer = makeFeedbackGh({
      checks: [actionsCheckRun('Check', 'FAILURE'), lint],
      runJobs: { 47: [runJob(3, 'Check', 'success')], 48: [runJob(4, 'Lint', 'success')] },
    });

    const runGh: RunGh = (ghArguments) => {
      if (!isRunsCall(ghArguments)) {
        return answer(ghArguments);
      }

      const event = ghArguments.find((argument) => argument.startsWith('event=')) ?? '';
      const latestRunId = event === 'event=push' ? 47 : 48;

      events.push(event);

      return makeRunsResponse([workflowRun(latestRunId)]);
    };

    const checks = readFeedbackChecks(base, {
      runGh,
      makeLogFolder: () => '/logs',
      writeFile: () => undefined,
    });

    const baseRuns = checks.map(
      (check) => 'base' in check && 'runId' in check.base && check.base.runId,
    );

    expect(events).toEqual(['event=push', 'event=merge_group']);
    expect(baseRuns).toEqual([47, 48]);
  });

  test('reads a base run for each workflow of the failing checks', () => {
    const calls: string[][] = [];

    const release = actionsCheckRun('Release', 'FAILURE', {
      databaseId: 2,
      detailsUrl: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/2`,
      checkSuite: {
        app: { databaseId: 15_368 },
        workflowRun: { databaseId: runId, event: 'pull_request', workflow: { databaseId: 9 } },
      },
    });

    readChecks({ checks: [actionsCheckRun('Check', 'FAILURE'), release] }, calls);

    const workflowPaths = calls
      .filter(isRunsCall)
      .map((call) => call.find((argument) => argument.endsWith('/runs')));

    expect(workflowPaths).toEqual([
      `repos/sQVe/fyr/actions/workflows/${ciWorkflowId}/runs`,
      'repos/sQVe/fyr/actions/workflows/9/runs',
    ]);
  });

  test('says which base run has no job of the same name', () => {
    const checks = readChecks({
      ...failingCheck,
      baseRuns: [workflowRun(47)],
      runJobs: { 47: [runJob(1, 'Lint', 'failure'), runJob(2, 'check', 'failure')] },
    });

    expect(checks.map((check) => 'base' in check && check.base)).toEqual([
      {
        state: 'no-job',
        runId: 47,
        attempt: 1,
        headSha: baseHead,
        link: 'https://github.com/sQVe/fyr/actions/runs/47',
      },
    ]);
  });

  test.each(['failure', 'timed_out', 'action_required', 'cancelled'])(
    'adds the failed log of a base job that ended as %s',
    (conclusion) => {
      const checks = readChecks({
        ...failingCheck,
        baseRuns: [workflowRun(47)],
        runJobs: { 47: [runJob(2, 'Check', conclusion)] },
        logs: { 2: 'Check\tTest\tTimeout on main' },
      });

      expect(checks.map((check) => 'base' in check && check.base)).toEqual([
        expect.objectContaining({
          conclusion,
          log: {
            state: 'available',
            tail: 'Check\tTest\tTimeout on main',
            isCut: false,
            path: '/logs/job-2.log',
          },
        }),
      ]);
    },
  );

  test.each(['success', 'skipped', 'neutral', null])(
    'reads no log of a base job with the conclusion %s',
    (conclusion) => {
      const calls: string[][] = [];

      const checks = readChecks(
        {
          ...failingCheck,
          baseRuns: [workflowRun(47)],
          runJobs: { 47: [runJob(2, 'Check', conclusion)] },
          logs: { 2: 'A log that nobody asked for' },
        },
        calls,
      );

      const logCalls = calls.filter(
        (ghArguments) => ghArguments[ghArguments.indexOf('--job') + 1] === '2',
      );

      expect({ base: checks.map((check) => 'base' in check && check.base), logCalls }).toEqual({
        base: [expect.objectContaining({ conclusion, log: null })],
        logCalls: [],
      });
    },
  );
});
