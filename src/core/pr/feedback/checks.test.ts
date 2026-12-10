import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { isRunsCall, makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { logPathIn, readWithLogs } from '../../../../tests/feedbackLogs.ts';
import {
  actionsCheckRun,
  appCheckRun,
  ciWorkflowId,
  commitStatus,
  makeRunsResponse,
  runJob,
  workflowRun,
} from '../../../../tests/feedbackResponse.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { baseHead, head, repository } from '../../../../tests/pullRequestResponse.ts';
import type { RunGh } from '../gh/gh.ts';
import { readFeedbackChecks } from './checks.ts';

const jobId = 146_144_666_842;
const runId = 47_669_376_169;
const base = { repository, number: 30, baseRefName: 'release/1.x' };

const readChecksOn = (runGh: RunGh) =>
  readWithLogs((temporaryFolder) => readFeedbackChecks(base, temporaryFolder)).pipe(withGh(runGh));

const readChecks = (gitHub: FeedbackGitHub, calls: string[][] = []) =>
  readChecksOn(makeFeedbackGh(gitHub, calls)).pipe(Effect.map((read) => read.value));

const failingCheck = { checks: [actionsCheckRun('Check', 'FAILURE')] };

const isJobsPath = (argument: string): boolean => argument.includes('/jobs?');

// The attempt of a log read follows `--attempt`; the attempt of a jobs read is in its path.
const isAttemptValue = (argument: string, index: number, ghArguments: string[]): boolean =>
  ghArguments[index - 1] === '--attempt' || isJobsPath(argument);

describe('readFeedbackChecks', () => {
  it.effect('describes a failing check outside GitHub Actions by its name and link', () =>
    Effect.gen(function* () {
      const checks = yield* readChecks({
        checks: [
          appCheckRun('Scan', 'FAILURE'),
          { ...commitStatus('deploy', 'ERROR'), targetUrl: null },
        ],
      });

      expect(checks).toEqual([
        { kind: 'other', name: 'Scan', link: 'https://checks.example/Scan' },
        { kind: 'other', name: 'deploy', link: null },
      ]);
    }),
  );

  it.effect(
    'adds the run, the attempt, the head and the failed log to a GitHub Actions check',
    () =>
      Effect.gen(function* () {
        const read = yield* readChecksOn(
          makeFeedbackGh({
            ...failingCheck,
            jobs: { [jobId]: { run_attempt: 2 } },
            logs: { [jobId]: 'Check\tTest\tAssertionError\n' },
          }),
        );

        expect(read.value).toEqual([
          {
            kind: 'actions',
            name: 'Check',
            link: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/${jobId}`,
            workflowId: ciWorkflowId,
            runId,
            jobId,
            attempt: 2,
            headSha: head,
            rerunnable: false,
            event: 'pull_request',
            log: {
              state: 'available',
              tail: 'Check\tTest\tAssertionError',
              isCut: false,
              path: logPathIn(read.logFolders, jobId),
            },
            base: { state: 'no-run' },
          },
        ]);
      }),
  );

  it.effect('finds the job of the same name in the latest completed run of the base branch', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const checks = yield* readChecks(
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
    }),
  );

  it.effect.each([
    ['pull_request', 'push'],
    ['pull_request_target', 'push'],
    ['merge_group', 'merge_group'],
  ])('reads the base runs of a %s check on the %s event', ([event, baseEvent]) =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const checkSuite = {
        app: { databaseId: 15_368 },
        workflowRun: { databaseId: runId, event, workflow: { databaseId: ciWorkflowId } },
      };

      const checks = [actionsCheckRun('Check', 'FAILURE', { checkSuite })];

      yield* readChecks({ checks, baseRuns: [workflowRun(47)], runJobs: { 47: [] } }, calls);

      const eventFilters = calls
        .filter(isRunsCall)
        .flatMap((call) => call.filter((argument) => argument.startsWith('event=')));

      expect(eventFilters).toEqual([`event=${baseEvent}`]);
    }),
  );

  it.effect('reads each log and the base jobs from the attempt that the document names', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* readChecks(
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
    }),
  );

  it.effect('compares the failing checks of one workflow with one base run', () =>
    Effect.gen(function* () {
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

      const checks = (yield* readChecksOn(runGh)).value;

      const baseRuns = checks.map(
        (check) => 'base' in check && 'runId' in check.base && check.base.runId,
      );

      const jobsPaths = calls.flatMap((call) => call.filter(isJobsPath));

      expect(baseRuns).toEqual([47, 47]);
      expect(jobsPaths).toEqual(['repos/sQVe/fyr/actions/runs/47/attempts/1/jobs?per_page=100']);
    }),
  );

  it.effect('reads separate base runs for checks of the same workflow on different events', () =>
    Effect.gen(function* () {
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

      const checks = (yield* readChecksOn(runGh)).value;

      const baseRuns = checks.map(
        (check) => 'base' in check && 'runId' in check.base && check.base.runId,
      );

      expect(events).toEqual(['event=push', 'event=merge_group']);
      expect(baseRuns).toEqual([47, 48]);
    }),
  );

  it.effect('reads a base run for each workflow of the failing checks', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const release = actionsCheckRun('Release', 'FAILURE', {
        databaseId: 2,
        detailsUrl: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/2`,
        checkSuite: {
          app: { databaseId: 15_368 },
          workflowRun: { databaseId: runId, event: 'pull_request', workflow: { databaseId: 9 } },
        },
      });

      yield* readChecks({ checks: [actionsCheckRun('Check', 'FAILURE'), release] }, calls);

      const workflowPaths = calls
        .filter(isRunsCall)
        .map((call) => call.find((argument) => argument.endsWith('/runs')));

      expect(workflowPaths).toEqual([
        `repos/sQVe/fyr/actions/workflows/${ciWorkflowId}/runs`,
        'repos/sQVe/fyr/actions/workflows/9/runs',
      ]);
    }),
  );

  it.effect('says which base run has no job of the same name', () =>
    Effect.gen(function* () {
      const checks = yield* readChecks({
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
    }),
  );

  it.effect.each(['failure', 'timed_out', 'action_required', 'cancelled'])(
    'adds the failed log of a base job that ended as %s',
    (conclusion) =>
      Effect.gen(function* () {
        const read = yield* readChecksOn(
          makeFeedbackGh({
            ...failingCheck,
            baseRuns: [workflowRun(47)],
            runJobs: { 47: [runJob(2, 'Check', conclusion)] },
            logs: { 2: 'Check\tTest\tTimeout on main' },
          }),
        );

        expect(read.value.map((check) => 'base' in check && check.base)).toEqual([
          expect.objectContaining({
            conclusion,
            log: {
              state: 'available',
              tail: 'Check\tTest\tTimeout on main',
              isCut: false,
              path: logPathIn(read.logFolders, 2),
            },
          }),
        ]);
      }),
  );

  it.effect.each(['success', 'skipped', 'neutral', null])(
    'reads no log of a base job with the conclusion %s',
    (conclusion) =>
      Effect.gen(function* () {
        const calls: string[][] = [];

        const checks = yield* readChecks(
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
      }),
  );
});

const readRerunnable = (jobAttempt: number, latestAttempt: number) =>
  Effect.map(
    readChecks({
      ...failingCheck,
      jobs: { [jobId]: { run_attempt: jobAttempt } },
      runAttempts: { [runId]: latestAttempt },
    }),
    (checks) => checks.map((check) => 'rerunnable' in check && check.rerunnable),
  );

describe('readFeedbackChecks, for a rerun', () => {
  it.effect.each<[number, number, boolean]>([
    [1, 1, true],
    [1, 2, false],
    [2, 2, false],
  ])(
    'says for a job of attempt %i in a run at attempt %i that rerunnable is %s',
    ([jobAttempt, latestAttempt, rerunnable]) =>
      Effect.gen(function* () {
        expect(yield* readRerunnable(jobAttempt, latestAttempt)).toEqual([rerunnable]);
      }),
  );

  it.effect('reads no run for a job past its first attempt', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const checks = yield* readChecks(
        { ...failingCheck, jobs: { [jobId]: { run_attempt: 2 } }, runAttempts: { [runId]: 2 } },
        calls,
      );

      const runCalls = calls.filter((ghArguments) =>
        ghArguments.includes(`repos/sQVe/fyr/actions/runs/${runId}`),
      );

      expect(checks).toMatchObject([{ rerunnable: false }]);
      expect(runCalls).toEqual([]);
    }),
  );

  it.effect('asks for the latest attempt of a run once for its jobs', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const lint = actionsCheckRun('Lint', 'FAILURE', {
        databaseId: 2,
        detailsUrl: `https://github.com/sQVe/fyr/actions/runs/${runId}/job/2`,
      });

      const checks = yield* readChecks(
        {
          checks: [actionsCheckRun('Check', 'FAILURE'), lint],
          jobs: { [jobId]: { run_attempt: 1 }, 2: { run_attempt: 1 } },
          runAttempts: { [runId]: 1 },
        },
        calls,
      );

      const runCalls = calls.filter((ghArguments) =>
        ghArguments.includes(`repos/sQVe/fyr/actions/runs/${runId}`),
      );

      expect(checks).toMatchObject([{ rerunnable: true }, { rerunnable: true }]);
      expect(runCalls).toHaveLength(1);
    }),
  );
});
