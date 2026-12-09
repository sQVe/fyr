import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { read } from '../../../../tests/pullRequestFacts.ts';
import {
  actionsAppId,
  appChecksRule,
  baseHead,
  baseTarget,
  checkRun,
  connection,
  makePullRequestResponse,
  protectedCheck,
  protection,
  repository,
  requiredChecksRule,
  statusContext,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import { readWatchedPullRequest } from './pullRequest.ts';
import { GhResponseError } from './response.ts';

describe('readPullRequest', () => {
  test.each([
    { status: 'COMPLETED', conclusion: 'SUCCESS', state: 'passed' },
    { status: 'COMPLETED', conclusion: 'FAILURE', state: 'failed' },
    { status: 'COMPLETED', conclusion: 'TIMED_OUT', state: 'failed' },
    { status: 'COMPLETED', conclusion: 'CANCELLED', state: 'failed' },
    { status: 'COMPLETED', conclusion: 'ACTION_REQUIRED', state: 'failed' },
    { status: 'COMPLETED', conclusion: 'STARTUP_FAILURE', state: 'failed' },
    { status: 'COMPLETED', conclusion: 'STALE', state: 'failed' },
    { status: 'COMPLETED', conclusion: 'NEUTRAL', state: 'neutral' },
    { status: 'COMPLETED', conclusion: 'SKIPPED', state: 'skipped' },
    { status: 'IN_PROGRESS', conclusion: null, state: 'pending' },
    { status: 'QUEUED', conclusion: null, state: 'pending' },
  ])('reads a $status check run that concluded $conclusion as $state', (row) => {
    const facts = read({
      statusCheckRollup: {
        contexts: connection([checkRun('Check', row.status, row.conclusion)]),
      },
    });

    expect(facts.checks).toEqual([
      { name: 'Check', state: row.state, isRequired: true, appId: actionsAppId },
    ]);
  });

  test.each([
    { reported: 'SUCCESS', state: 'passed' },
    { reported: 'FAILURE', state: 'failed' },
    { reported: 'ERROR', state: 'failed' },
    { reported: 'PENDING', state: 'pending' },
    { reported: 'EXPECTED', state: 'pending' },
  ])('reads a commit status that reports $reported as $state', (row) => {
    const facts = read({
      statusCheckRollup: { contexts: connection([statusContext('ci/build', row.reported)]) },
    });

    expect(facts.checks).toEqual([{ name: 'ci/build', state: row.state, isRequired: false }]);
  });

  test.each([
    { name: 'the later run is listed last', order: [0, 1] },
    { name: 'the later run is listed first', order: [1, 0] },
  ])('keeps only the run with the highest ID per check and app when $name', ({ order }) => {
    const runs = [
      checkRun('Check', 'COMPLETED', 'FAILURE', { databaseId: 99 }),
      checkRun('Check', 'COMPLETED', 'SUCCESS', { databaseId: 100 }),
    ];

    const facts = read({
      statusCheckRollup: { contexts: connection(order.map((index) => runs[index])) },
    });

    expect(facts.checks).toEqual([
      { name: 'Check', state: 'passed', isRequired: true, appId: actionsAppId },
    ]);
  });

  test.each([
    { name: 'the queued run is listed last', order: [0, 1] },
    { name: 'the queued run is listed first', order: [1, 0] },
  ])('lets a finished rerun replace an earlier run that never started when $name', ({ order }) => {
    const runs = [
      checkRun('Check', 'COMPLETED', 'SUCCESS', { databaseId: 144_987_578_190 }),
      checkRun('Check', 'QUEUED', null, { databaseId: 144_982_144_921 }),
    ];

    const facts = read({
      statusCheckRollup: { contexts: connection(order.map((index) => runs[index])) },
    });

    expect(facts.checks).toEqual([
      { name: 'Check', state: 'passed', isRequired: true, appId: actionsAppId },
    ]);
  });

  test('counts a rerun that has not finished as the latest run', () => {
    const facts = read({
      statusCheckRollup: {
        contexts: connection([
          checkRun('Check', 'QUEUED', null, { databaseId: 144_987_578_190 }),
          checkRun('Check', 'COMPLETED', 'SUCCESS', { databaseId: 144_982_144_921 }),
        ]),
      },
    });

    expect(facts.checks).toEqual([
      { name: 'Check', state: 'pending', isRequired: true, appId: actionsAppId },
    ]);
  });

  test('keeps runs that share a name but come from different apps or have no app', () => {
    const facts = read({
      statusCheckRollup: {
        contexts: connection([
          checkRun('CodeQL', 'COMPLETED', 'FAILURE'),
          checkRun('CodeQL', 'COMPLETED', 'SUCCESS', {
            checkSuite: { app: { databaseId: 57_789 } },
          }),
          checkRun('CodeQL', 'COMPLETED', 'NEUTRAL', {
            checkSuite: { app: null },
          }),
          checkRun('Lint', 'COMPLETED', 'SKIPPED'),
          statusContext('CodeQL', 'PENDING'),
        ]),
      },
    });

    expect(facts.checks).toEqual([
      { name: 'CodeQL', state: 'failed', isRequired: false, appId: actionsAppId },
      { name: 'CodeQL', state: 'passed', isRequired: false, appId: 57_789 },
      { name: 'CodeQL', state: 'neutral', isRequired: false },
      { name: 'Lint', state: 'skipped', isRequired: false, appId: actionsAppId },
      { name: 'CodeQL', state: 'pending', isRequired: false },
    ]);
  });

  test('reads no checks when nothing reported on the head', () => {
    expect(read({ statusCheckRollup: null }).checks).toEqual([]);
  });

  test('marks a check as required when a ruleset, branch protection or GitHub says so', () => {
    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: protection([protectedCheck('Lint'), protectedCheck('Docs')]),
        rules: connection([requiredChecksRule('Build'), requiredChecksRule('Check', 'Deploy')]),
      },
      statusCheckRollup: {
        contexts: connection([
          checkRun('Check', 'COMPLETED', 'SUCCESS'),
          checkRun('Lint', 'COMPLETED', 'SUCCESS'),
          checkRun('Scan', 'COMPLETED', 'SUCCESS', { isRequired: true }),
          checkRun('Unit', 'COMPLETED', 'SUCCESS'),
          statusContext('ci/build', 'SUCCESS', true),
          statusContext('ci/docs', 'SUCCESS'),
        ]),
      },
    });

    expect({ checks: facts.checks, missingCheckNames: facts.missingCheckNames }).toEqual({
      checks: [
        { name: 'Check', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'Lint', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'Scan', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'Unit', state: 'passed', isRequired: false, appId: actionsAppId },
        { name: 'ci/build', state: 'passed', isRequired: true },
        { name: 'ci/docs', state: 'passed', isRequired: false },
      ],
      missingCheckNames: ['Build', 'Deploy', 'Docs'],
    });
  });

  test('lets only a run from the app a ruleset names satisfy its required check', () => {
    const otherApp = { checkSuite: { app: { databaseId: 57_789 } } };
    const noApp = { checkSuite: { app: null } };

    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([appChecksRule(actionsAppId, 'Check', 'Build', 'Deploy')]),
      },
      statusCheckRollup: {
        contexts: connection([
          checkRun('Check', 'COMPLETED', 'SUCCESS', otherApp),
          checkRun('Build', 'COMPLETED', 'FAILURE'),
          checkRun('Build', 'COMPLETED', 'SUCCESS', otherApp),
          checkRun('Deploy', 'COMPLETED', 'SUCCESS', noApp),
        ]),
      },
    });

    expect({ checks: facts.checks, missingCheckNames: facts.missingCheckNames }).toEqual({
      checks: [
        { name: 'Check', state: 'passed', isRequired: false, appId: 57_789 },
        { name: 'Build', state: 'failed', isRequired: true, appId: actionsAppId },
        { name: 'Build', state: 'passed', isRequired: false, appId: 57_789 },
        { name: 'Deploy', state: 'passed', isRequired: false },
      ],
      missingCheckNames: ['Check', 'Deploy'],
    });
  });

  test('lets only a run from the app that branch protection names satisfy its required check', () => {
    const otherApp = { checkSuite: { app: { databaseId: 57_789 } } };

    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: protection([
          protectedCheck('Check', actionsAppId),
          protectedCheck('Build', actionsAppId),
          protectedCheck('Lint'),
        ]),
        rules: connection([]),
      },
      statusCheckRollup: {
        contexts: connection([
          checkRun('Check', 'COMPLETED', 'SUCCESS', otherApp),
          checkRun('Build', 'COMPLETED', 'SUCCESS'),
          checkRun('Lint', 'COMPLETED', 'SUCCESS', otherApp),
        ]),
      },
    });

    expect({ checks: facts.checks, missingCheckNames: facts.missingCheckNames }).toEqual({
      checks: [
        { name: 'Check', state: 'passed', isRequired: false, appId: 57_789 },
        { name: 'Build', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'Lint', state: 'passed', isRequired: true, appId: 57_789 },
      ],
      missingCheckNames: ['Check'],
    });
  });

  test('lets a commit status satisfy a check with a named app only when GitHub marks it required', () => {
    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([appChecksRule(actionsAppId, 'ci/build', 'ci/docs')]),
      },
      statusCheckRollup: {
        contexts: connection([
          statusContext('ci/build', 'SUCCESS', true),
          statusContext('ci/docs', 'SUCCESS'),
        ]),
      },
    });

    expect({ checks: facts.checks, missingCheckNames: facts.missingCheckNames }).toEqual({
      checks: [
        { name: 'ci/build', state: 'passed', isRequired: true },
        { name: 'ci/docs', state: 'passed', isRequired: false },
      ],
      missingCheckNames: ['ci/docs'],
    });
  });

  test('reads no required checks when the base branch has no rule for them', () => {
    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([{ parameters: {} }]),
      },
      statusCheckRollup: { contexts: connection([checkRun('Check', 'COMPLETED', 'SUCCESS')]) },
    });

    expect({ checks: facts.checks, missingCheckNames: facts.missingCheckNames }).toEqual({
      checks: [{ name: 'Check', state: 'passed', isRequired: false, appId: actionsAppId }],
      missingCheckNames: [],
    });
  });

  it.effect.each([
    { reported: 'MERGED', state: 'merged' },
    { reported: 'CLOSED', state: 'closed' },
  ])(
    'reads for a watcher a pull request that is $state and whose base branch is gone, with no rule',
    ({ reported, state }) =>
      Effect.gen(function* () {
        const output = makePullRequestResponse({ state: reported, baseRef: null });
        const facts = yield* readWatchedPullRequest(repository, 30).pipe(withGh(() => output));

        expect(facts.state).toBe(state);
        expect(facts.baseHead).toBeUndefined();
        expect(facts.requiresUpToDateBranch).toBe(false);
        expect(facts.missingCheckNames).toEqual([]);

        expect(facts.checks).toEqual([
          { name: 'Check', state: 'passed', isRequired: true, appId: actionsAppId },
          { name: 'review / OCR review', state: 'passed', isRequired: true, appId: actionsAppId },
          { name: 'Dependency review', state: 'failed', isRequired: false, appId: actionsAppId },
        ]);
      }),
  );

  test('reads the commit that the base branch points at', () => {
    expect(read().baseHead).toBe(baseHead);
  });

  it.effect('refuses for a watcher an open pull request whose base branch is gone', () =>
    Effect.gen(function* () {
      const output = makePullRequestResponse({ baseRef: null });
      const reading = readWatchedPullRequest(repository, 30).pipe(withGh(() => output));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(
        new GhResponseError({
          message: 'the base branch no longer exists, so its required checks are unknown',
        }),
      );
    }),
  );

  test.each([
    {
      name: 'a ruleset that names a check says so',
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([requiredChecksRule('Lint'), upToDateRule]),
      },
    },
    {
      name: 'a branch protection that names a check says so',
      baseRef: {
        target: baseTarget,
        branchProtectionRule: protection([protectedCheck('Check')], true),
        rules: connection([]),
      },
    },
  ])('requires an up-to-date branch when $name', ({ baseRef }) => {
    expect(read({ baseRef }).requiresUpToDateBranch).toBe(true);
  });

  test.each([
    {
      name: 'a ruleset',
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([
          requiredChecksRule('Check'),
          { parameters: { strictRequiredStatusChecksPolicy: true, requiredStatusChecks: [] } },
        ]),
      },
    },
    {
      name: 'the branch protection',
      baseRef: {
        target: baseTarget,
        branchProtectionRule: protection([], true),
        rules: connection([requiredChecksRule('Check')]),
      },
    },
  ])('requires no up-to-date branch when $name says so but names no check', ({ baseRef }) => {
    expect(read({ baseRef }).requiresUpToDateBranch).toBe(false);
  });

  test('requires no up-to-date branch when a ruleset sets the flag but lists no checks', () => {
    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([{ parameters: { strictRequiredStatusChecksPolicy: true } }]),
      },
    });

    expect(facts.requiresUpToDateBranch).toBe(false);
  });

  test('requires no up-to-date branch when neither a ruleset nor the branch protection does', () => {
    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: protection([]),
        rules: connection([{ parameters: {} }, { parameters: null }, requiredChecksRule('Check')]),
      },
    });

    expect(facts.requiresUpToDateBranch).toBe(false);
  });

  test.each([
    {
      name: 'an open pull request whose base branch no longer exists',
      changes: { baseRef: null },
      message: 'the base branch no longer exists, so its required checks are unknown',
    },
    {
      name: 'a merged pull request whose base branch no longer exists',
      changes: { state: 'MERGED', baseRef: null },
      message: 'the base branch no longer exists, so its required checks are unknown',
    },
    {
      name: 'a closed pull request whose base branch no longer exists',
      changes: { state: 'CLOSED', baseRef: null },
      message: 'the base branch no longer exists, so its required checks are unknown',
    },
    {
      name: 'a base branch that points at nothing',
      changes: { baseRef: { target: null, branchProtectionRule: null, rules: connection([]) } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.target: Expected object',
    },
    {
      name: 'a base branch whose commit has no ID',
      changes: { baseRef: { target: {}, branchProtectionRule: null, rules: connection([]) } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.target.oid: Missing key',
    },
    {
      name: 'a base branch that is not an object',
      changes: { baseRef: 'main' },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef: Expected object | null',
    },
    {
      name: 'a branch protection without its up-to-date flag',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: { requiredStatusChecks: [] },
          rules: connection([]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.branchProtectionRule.requiresStrictStatusChecks: Missing key',
    },
    {
      name: 'a ruleset whose up-to-date flag is not a boolean',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: null,
          rules: connection([
            { parameters: { strictRequiredStatusChecksPolicy: 'yes', requiredStatusChecks: [] } },
          ]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.rules.nodes[0].parameters.strictRequiredStatusChecksPolicy: Expected boolean',
    },
    {
      name: 'more branch rules than one page holds',
      changes: {
        baseRef: { target: baseTarget, branchProtectionRule: null, rules: connection([], true) },
      },
      message: "gh returned more than 100 entries in 'rules', and fyr reads only the first 100",
    },
    {
      name: 'more checks than one page holds',
      changes: { statusCheckRollup: { contexts: connection([], true) } },
      message: "gh returned more than 100 entries in 'contexts', and fyr reads only the first 100",
    },
    {
      name: 'a check conclusion it does not know',
      changes: {
        statusCheckRollup: { contexts: connection([checkRun('Check', 'COMPLETED', 'EXPLODED')]) },
      },
      message: "gh returned an unknown check conclusion: 'EXPLODED'",
    },
    {
      name: 'a finished check run without a conclusion',
      changes: {
        statusCheckRollup: { contexts: connection([checkRun('Check', 'COMPLETED', null)]) },
      },
      message: 'gh returned a completed check run without a conclusion',
    },
    {
      name: 'a commit status state it does not know',
      changes: {
        statusCheckRollup: { contexts: connection([statusContext('ci/build', 'EXPLODED')]) },
      },
      message: "gh returned an unknown commit status state: 'EXPLODED'",
    },
    {
      name: 'a kind of check it does not know',
      changes: {
        statusCheckRollup: { contexts: connection([{ __typename: 'Deployment', name: 'x' }]) },
      },
      message: "gh returned an unknown kind of check: 'Deployment'",
    },
    {
      name: 'a check run without its ID',
      changes: {
        statusCheckRollup: {
          contexts: connection([checkRun('Check', 'QUEUED', null, { databaseId: null })]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].databaseId: Expected number',
    },
    {
      name: 'a check run without its check suite',
      changes: {
        statusCheckRollup: {
          contexts: connection([checkRun('Check', 'QUEUED', null, { checkSuite: null })]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].checkSuite: Expected object',
    },
    {
      name: 'a check run whose app is not an object',
      changes: {
        statusCheckRollup: {
          contexts: connection([
            checkRun('Check', 'QUEUED', null, { checkSuite: { app: 15_368 } }),
          ]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].checkSuite.app: Expected object | null',
    },
    {
      name: 'a check run whose app has no number',
      changes: {
        statusCheckRollup: {
          contexts: connection([
            checkRun('Check', 'QUEUED', null, { checkSuite: { app: { databaseId: '15368' } } }),
          ]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].checkSuite.app.databaseId: Expected number | null',
    },
    {
      name: 'a check without its required flag',
      changes: {
        statusCheckRollup: {
          contexts: connection([checkRun('Check', 'QUEUED', null, { isRequired: undefined })]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.statusCheckRollup.contexts.nodes[0].isRequired: Missing key',
    },
    {
      name: 'a required check rule that is not a list',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: null,
          rules: connection([{ parameters: { requiredStatusChecks: 'Check' } }]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.rules.nodes[0].parameters.requiredStatusChecks: Expected array',
    },
    {
      name: 'a required check whose app is not a number',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: null,
          rules: connection([
            {
              parameters: { requiredStatusChecks: [{ context: 'Check', integrationId: '15368' }] },
            },
          ]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.rules.nodes[0].parameters.requiredStatusChecks[0].integrationId: Expected number | null',
    },
    {
      name: 'branch protection checks that are not a list',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: protection(null),
          rules: connection([]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.branchProtectionRule.requiredStatusChecks: Expected array',
    },
    {
      name: 'a branch protection check without a name',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: protection([{ app: null }]),
          rules: connection([]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.branchProtectionRule.requiredStatusChecks[0].context: Missing key',
    },
    {
      name: 'a branch protection check whose app is not an object',
      changes: {
        baseRef: {
          target: baseTarget,
          branchProtectionRule: protection([{ context: 'Check', app: 15_368 }]),
          rules: connection([]),
        },
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.baseRef.branchProtectionRule.requiredStatusChecks[0].app: Expected object | null',
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new GhResponseError({ message }));
  });
});
