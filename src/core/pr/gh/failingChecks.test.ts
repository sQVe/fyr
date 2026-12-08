import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import {
  actionsCheckRun,
  appCheckRun,
  ciWorkflowId,
  commitStatus,
  makeChecksResponse,
  page,
} from '../../../../tests/feedbackResponse.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { readBothWays, withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { readFailingChecks, readFailingChecksSync } from './failingChecks.ts';
import { GhResponseError } from './response.ts';

const target = { repository, number: 30 };

const readNames = (contexts: Record<string, unknown>[]): string[] =>
  readFailingChecksSync(target, () => makeChecksResponse(page(contexts))).map(
    (check) => check.name,
  );

describe('readFailingChecksSync', () => {
  test('reads each failing check, from every page', () => {
    const calls: string[][] = [];

    const pages = [
      page([actionsCheckRun('Check', 'FAILURE'), actionsCheckRun('Lint', 'SUCCESS')], 'next'),
      page([appCheckRun('Scan', 'CANCELLED'), commitStatus('deploy', 'ERROR')]),
    ];

    const checks = readFailingChecksSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return makeChecksResponse(pages[calls.length - 1] ?? page([]));
    });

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
  });

  test('reads no check for a head that has no check', () => {
    const checks = readFailingChecksSync(target, () => makeChecksResponse(null));

    expect(checks).toEqual([]);
  });

  test('counts only the latest run of a check per name, app, workflow and event', () => {
    const workflowRun = { databaseId: 5, event: 'pull_request', workflow: { databaseId: 9 } };
    const checkSuite = { app: { databaseId: 15_368 }, workflowRun };
    const pushed = { ...checkSuite, workflowRun: { ...workflowRun, event: 'push' } };

    const otherWorkflow = {
      ...checkSuite,
      workflowRun: { ...workflowRun, workflow: { databaseId: 8 } },
    };

    const otherApp = { ...checkSuite, app: null };

    const checks = readFailingChecksSync(target, () =>
      makeChecksResponse(
        page([
          actionsCheckRun('Rerun passed', 'SUCCESS', { databaseId: 12, checkSuite }),
          actionsCheckRun('Rerun passed', 'FAILURE', { databaseId: 11, checkSuite }),
          actionsCheckRun('Rerun failed', 'SUCCESS', { databaseId: 21, checkSuite }),
          actionsCheckRun('Rerun failed', 'FAILURE', { databaseId: 22, checkSuite }),
          actionsCheckRun('Shared name', 'SUCCESS', { databaseId: 35, checkSuite }),
          actionsCheckRun('Shared name', 'FAILURE', { databaseId: 31, checkSuite: pushed }),
          actionsCheckRun('Shared name', 'FAILURE', { databaseId: 32, checkSuite: otherWorkflow }),
          actionsCheckRun('Shared name', 'FAILURE', { databaseId: 33, checkSuite: otherApp }),
        ]),
      ),
    );

    expect(checks.map((check) => [check.name, 'jobId' in check ? check.jobId : undefined])).toEqual(
      [
        ['Rerun failed', 22],
        ['Shared name', 31],
        ['Shared name', 32],
        ['Shared name', 33],
      ],
    );
  });

  test.each(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED', 'STARTUP_FAILURE', 'STALE'])(
    'counts a check run that ended as %s as failing',
    (conclusion) => {
      expect(readNames([appCheckRun('Scan', conclusion)])).toEqual(['Scan']);
    },
  );

  test.each(['SUCCESS', 'SKIPPED', 'NEUTRAL', null])(
    'does not count a check run with the conclusion %s as failing',
    (conclusion) => {
      expect(readNames([appCheckRun('Scan', conclusion)])).toEqual([]);
    },
  );

  test.each([
    ['ERROR', ['deploy']],
    ['FAILURE', ['deploy']],
    ['PENDING', []],
    ['EXPECTED', []],
    ['SUCCESS', []],
  ])('reads a commit status in the state %s as failing or not', (state, names) => {
    expect(readNames([commitStatus('deploy', state)])).toEqual(names);
  });

  test('refuses a kind of check that it does not know', () => {
    expect(() => readNames([{ __typename: 'Deployment' }])).toThrow(
      new GhResponseError({ message: "gh returned an unknown kind of check: 'Deployment'" }),
    );
  });
});

describe('readFailingChecks', () => {
  it.effect('reads each failing check, from every page, as the synchronous read does', () =>
    Effect.gen(function* () {
      const pages = [
        page([actionsCheckRun('Check', 'FAILURE'), actionsCheckRun('Lint', 'SUCCESS')], 'next'),
        page([appCheckRun('Scan', 'CANCELLED'), commitStatus('deploy', 'ERROR')]),
      ];

      const answerPages = () => {
        let calls = 0;

        return () => {
          calls += 1;

          return makeChecksResponse(pages[calls - 1] ?? page([]));
        };
      };

      const both = yield* readBothWays(
        readFailingChecks(target),
        (runGh) => readFailingChecksSync(target, runGh),
        answerPages,
      );

      expect(both.effect).toEqual(both.sync);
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
      const failure = yield* failureFields(reading);

      const message =
        'gh returned an unexpected response at ' +
        'data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].name: Expected string';

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );

  it.effect('fails on a kind of check that it does not know', () =>
    Effect.gen(function* () {
      const output = makeChecksResponse(page([{ __typename: 'Deployment' }]));
      const reading = readFailingChecks(target).pipe(withGh(() => output));
      const failure = yield* failureFields(reading);
      const message = "gh returned an unknown kind of check: 'Deployment'";

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );
});
