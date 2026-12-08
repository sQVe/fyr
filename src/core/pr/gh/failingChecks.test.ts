import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import {
  actionsCheckRun,
  appCheckRun,
  ciWorkflowId,
  commitStatus,
  makeChecksResponse,
  page,
} from '../../../../tests/feedbackResponse.ts';
import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { readFailingChecks, readFailingChecksSync } from './failingChecks.ts';
import { GhResponseError } from './response.ts';

const target = { repository, number: 30 };

const readNames = (contexts: Record<string, unknown>[]) =>
  readFailingChecks(target).pipe(
    withGh(() => makeChecksResponse(page(contexts))),
    Effect.map((checks) => checks.map((check) => check.name)),
  );

describe('readFailingChecks', () => {
  it.effect('reads each failing check, from every page', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const pages = [
        page([actionsCheckRun('Check', 'FAILURE'), actionsCheckRun('Lint', 'SUCCESS')], 'next'),
        page([appCheckRun('Scan', 'CANCELLED'), commitStatus('deploy', 'ERROR')]),
      ];

      const checks = yield* readFailingChecks(target).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeChecksResponse(pages[calls.length - 1] ?? page([]));
        }),
      );

      expect({ cursors: calls.map((ghArguments) => ghArguments.at(-3)), checks }).toEqual({
        cursors: ['number=30', 'cursor=next'],
        checks: [
          {
            kind: 'actions',
            name: 'Check',
            link: 'https://github.com/sQVe/fyr/actions/runs/47669376169/job/146144666842',
            workflowId: ciWorkflowId,
            runId: 47_669_376_169,
            jobId: 146_144_666_842,
            event: 'pull_request',
          },
          { kind: 'other', name: 'Scan', link: 'https://checks.example/Scan' },
          { kind: 'other', name: 'deploy', link: 'https://status.example/deploy' },
        ],
      });
    }),
  );

  it.effect('counts only the latest run of a check per name, app, workflow and event', () =>
    Effect.gen(function* () {
      const workflowRun = { databaseId: 5, event: 'pull_request', workflow: { databaseId: 9 } };
      const checkSuite = { app: { databaseId: 15_368 }, workflowRun };
      const pushed = { ...checkSuite, workflowRun: { ...workflowRun, event: 'push' } };

      const otherWorkflow = {
        ...checkSuite,
        workflowRun: { ...workflowRun, workflow: { databaseId: 8 } },
      };

      const otherApp = { ...checkSuite, app: null };

      const checks = yield* readFailingChecks(target).pipe(
        withGh(() =>
          makeChecksResponse(
            page([
              actionsCheckRun('Rerun passed', 'SUCCESS', { databaseId: 12, checkSuite }),
              actionsCheckRun('Rerun passed', 'FAILURE', { databaseId: 11, checkSuite }),
              actionsCheckRun('Rerun failed', 'SUCCESS', { databaseId: 21, checkSuite }),
              actionsCheckRun('Rerun failed', 'FAILURE', { databaseId: 22, checkSuite }),
              actionsCheckRun('Shared name', 'SUCCESS', { databaseId: 35, checkSuite }),
              actionsCheckRun('Shared name', 'FAILURE', { databaseId: 31, checkSuite: pushed }),
              actionsCheckRun('Shared name', 'FAILURE', {
                databaseId: 32,
                checkSuite: otherWorkflow,
              }),
              actionsCheckRun('Shared name', 'FAILURE', { databaseId: 33, checkSuite: otherApp }),
            ]),
          ),
        ),
      );

      expect(
        checks.map((check) => [check.name, 'jobId' in check ? check.jobId : undefined]),
      ).toEqual([
        ['Rerun failed', 22],
        ['Shared name', 31],
        ['Shared name', 32],
        ['Shared name', 33],
      ]);
    }),
  );

  it.effect.each([
    'FAILURE',
    'TIMED_OUT',
    'ACTION_REQUIRED',
    'CANCELLED',
    'STARTUP_FAILURE',
    'STALE',
  ])('counts a check run that ended as %s as failing', (conclusion) =>
    Effect.gen(function* () {
      expect(yield* readNames([appCheckRun('Scan', conclusion)])).toEqual(['Scan']);
    }),
  );

  it.effect.each([
    { conclusion: 'SUCCESS' },
    { conclusion: 'SKIPPED' },
    { conclusion: 'NEUTRAL' },
    { conclusion: null },
  ])('does not count a check run with the conclusion $conclusion as failing', ({ conclusion }) =>
    Effect.gen(function* () {
      expect(yield* readNames([appCheckRun('Scan', conclusion)])).toEqual([]);
    }),
  );

  it.effect.each([
    { state: 'ERROR', names: ['deploy'] },
    { state: 'FAILURE', names: ['deploy'] },
    { state: 'PENDING', names: [] },
    { state: 'EXPECTED', names: [] },
    { state: 'SUCCESS', names: [] },
  ])('reads a commit status in the state $state as failing or not', ({ state, names }) =>
    Effect.gen(function* () {
      expect(yield* readNames([commitStatus('deploy', state)])).toEqual(names);
    }),
  );

  it.effect('reads no check when no check reported on the head', () =>
    Effect.gen(function* () {
      const checks = yield* readFailingChecks(target).pipe(withGh(() => makeChecksResponse(null)));

      expect(checks).toEqual([]);
    }),
  );

  it.effect('fails on a check run without a name', () =>
    Effect.gen(function* () {
      const output = makeChecksResponse(
        page([{ ...actionsCheckRun('Check', 'FAILURE'), name: 7 }]),
      );

      const reading = readFailingChecks(target).pipe(withGh(() => output));
      const failure = yield* failureOf(reading);

      const message =
        'gh returned an unexpected response at ' +
        'data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].name: Expected string';

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );

  it.effect('fails on a kind of check that it does not know', () =>
    Effect.gen(function* () {
      const output = makeChecksResponse(page([{ __typename: 'Deployment' }]));
      const reading = readFailingChecks(target).pipe(withGh(() => output));
      const failure = yield* failureOf(reading);
      const message = "gh returned an unknown kind of check: 'Deployment'";

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('readFailingChecksSync', () => {
  test('reads the failing checks through runGh', () => {
    const calls: string[][] = [];

    const checks = readFailingChecksSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return makeChecksResponse(page([appCheckRun('Scan', 'FAILURE')]));
    });

    expect({ calls: calls.length, names: checks.map((check) => check.name) }).toEqual({
      calls: 1,
      names: ['Scan'],
    });
  });
});
