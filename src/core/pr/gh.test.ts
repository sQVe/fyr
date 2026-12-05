import { afterEach, describe, expect, test, vi } from 'vitest';

import { makeGhExecutable } from '../../../tests/ghExecutable.ts';
import {
  actionsAppId,
  appChecksRule,
  checkRun,
  connection,
  earlierHead,
  head,
  makeBranchResponse,
  makePullRequestResponse,
  protectedCheck,
  requiredChecksRule,
  review,
  reviewRequest,
  statusContext,
} from '../../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { findBranchPullRequest, readPullRequest, runGhProcess } from './gh.ts';
import type { PullRequestFacts } from './gh.ts';

const read = (changes: Record<string, unknown> = {}): PullRequestFacts =>
  readPullRequest(30, () => makePullRequestResponse(changes));

describe('readPullRequest', () => {
  test('asks gh for one pull request of the current repository', () => {
    const calls: string[][] = [];

    readPullRequest(30, (ghArguments) => {
      calls.push(ghArguments);

      return makePullRequestResponse();
    });

    expect(calls).toEqual([
      [
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-F',
        'number=30',
        '-f',
        [
          'query=query($owner: String!, $name: String!, $number: Int!) {',
          '  repository(owner: $owner, name: $name) {',
          '    pullRequest(number: $number) {',
          '      headRefOid',
          '      isDraft',
          '      mergeable',
          '      mergeStateStatus',
          '      baseRef {',
          '        branchProtectionRule { requiredStatusChecks { context app { databaseId } } }',
          '        rules(first: 100) {',
          '          pageInfo { hasNextPage }',
          '          nodes {',
          '            parameters {',
          '              ... on RequiredStatusChecksParameters {',
          '                requiredStatusChecks { context integrationId }',
          '              }',
          '            }',
          '          }',
          '        }',
          '      }',
          '      reviewThreads(first: 100) {',
          '        pageInfo { hasNextPage }',
          '        nodes { isResolved }',
          '      }',
          '      reviews(first: 100) {',
          '        pageInfo { hasNextPage }',
          '        nodes {',
          '          state',
          '          author { __typename login }',
          '          commit { oid }',
          '        }',
          '      }',
          '      reviewRequests(first: 100) {',
          '        pageInfo { hasNextPage }',
          '        nodes {',
          '          requestedReviewer {',
          '            __typename',
          '            ... on Bot { login }',
          '          }',
          '        }',
          '      }',
          '      latestOpinionatedReviews(first: 100) {',
          '        pageInfo { hasNextPage }',
          '        nodes {',
          '          state',
          '          author { __typename login }',
          '        }',
          '      }',
          '      statusCheckRollup {',
          '        contexts(first: 100) {',
          '          pageInfo { hasNextPage }',
          '          nodes {',
          '            __typename',
          '            ... on CheckRun {',
          '              name',
          '              status',
          '              conclusion',
          '              databaseId',
          '              isRequired(pullRequestNumber: $number)',
          '              checkSuite { app { databaseId } }',
          '            }',
          '            ... on StatusContext {',
          '              context',
          '              state',
          '              isRequired(pullRequestNumber: $number)',
          '            }',
          '          }',
          '        }',
          '      }',
          '    }',
          '  }',
          '}',
        ].join('\n'),
      ],
    ]);
  });

  test('returns the facts of the head that gh reports', () => {
    const facts = read({
      reviewThreads: connection([
        { isResolved: true },
        { isResolved: false },
        { isResolved: false },
      ]),
    });

    expect(facts).toEqual({
      head,
      isDraft: false,
      checks: [
        { name: 'Check', state: 'passed', isRequired: true },
        { name: 'review / OCR review', state: 'passed', isRequired: true },
        { name: 'Dependency review', state: 'failed', isRequired: false },
      ],
      missingCheckNames: [],
      botReviews: [{ login: 'copilot-pull-request-reviewer', state: 'this-head' }],
      unresolvedThreads: 2,
      changesRequestedBy: [],
      mergeState: 'CLEAN',
      mergeable: 'MERGEABLE',
    });
  });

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

    expect(facts.checks).toEqual([{ name: 'Check', state: row.state, isRequired: true }]);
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

    expect(facts.checks).toEqual([{ name: 'Check', state: 'passed', isRequired: true }]);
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

    expect(facts.checks).toEqual([{ name: 'Check', state: 'passed', isRequired: true }]);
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

    expect(facts.checks).toEqual([{ name: 'Check', state: 'pending', isRequired: true }]);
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
      { name: 'CodeQL', state: 'failed', isRequired: false },
      { name: 'CodeQL', state: 'passed', isRequired: false },
      { name: 'CodeQL', state: 'neutral', isRequired: false },
      { name: 'Lint', state: 'skipped', isRequired: false },
      { name: 'CodeQL', state: 'pending', isRequired: false },
    ]);
  });

  test('reads no checks when nothing reported on the head', () => {
    expect(read({ statusCheckRollup: null }).checks).toEqual([]);
  });

  test('marks a check as required when a ruleset, branch protection or GitHub says so', () => {
    const facts = read({
      baseRef: {
        branchProtectionRule: {
          requiredStatusChecks: [protectedCheck('Lint'), protectedCheck('Docs')],
        },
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
        { name: 'Check', state: 'passed', isRequired: true },
        { name: 'Lint', state: 'passed', isRequired: true },
        { name: 'Scan', state: 'passed', isRequired: true },
        { name: 'Unit', state: 'passed', isRequired: false },
        { name: 'ci/build', state: 'passed', isRequired: true },
        { name: 'ci/docs', state: 'passed', isRequired: false },
      ],
      missingCheckNames: ['Build', 'Deploy', 'Docs'],
    });
  });

  test('lists a required check once when two rules name it and none reported', () => {
    const facts = read({
      baseRef: {
        branchProtectionRule: { requiredStatusChecks: [protectedCheck('Check')] },
        rules: connection([requiredChecksRule('Check'), appChecksRule(actionsAppId, 'Check')]),
      },
      statusCheckRollup: null,
    });

    expect(facts.missingCheckNames).toEqual(['Check']);
  });

  test('lets only a run from the app a ruleset names satisfy its required check', () => {
    const otherApp = { checkSuite: { app: { databaseId: 57_789 } } };
    const noApp = { checkSuite: { app: null } };

    const facts = read({
      baseRef: {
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
        { name: 'Check', state: 'passed', isRequired: false },
        { name: 'Build', state: 'failed', isRequired: true },
        { name: 'Build', state: 'passed', isRequired: false },
        { name: 'Deploy', state: 'passed', isRequired: false },
      ],
      missingCheckNames: ['Check', 'Deploy'],
    });
  });

  test('lets only a run from the app that branch protection names satisfy its required check', () => {
    const otherApp = { checkSuite: { app: { databaseId: 57_789 } } };

    const facts = read({
      baseRef: {
        branchProtectionRule: {
          requiredStatusChecks: [
            protectedCheck('Check', actionsAppId),
            protectedCheck('Build', actionsAppId),
            protectedCheck('Lint'),
          ],
        },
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
        { name: 'Check', state: 'passed', isRequired: false },
        { name: 'Build', state: 'passed', isRequired: true },
        { name: 'Lint', state: 'passed', isRequired: true },
      ],
      missingCheckNames: ['Check'],
    });
  });

  test('lets a commit status satisfy a check with a named app only when GitHub marks it required', () => {
    const facts = read({
      baseRef: {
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
      baseRef: { branchProtectionRule: null, rules: connection([{ parameters: {} }]) },
      statusCheckRollup: { contexts: connection([checkRun('Check', 'COMPLETED', 'SUCCESS')]) },
    });

    expect({ checks: facts.checks, missingCheckNames: facts.missingCheckNames }).toEqual({
      checks: [{ name: 'Check', state: 'passed', isRequired: false }],
      missingCheckNames: [],
    });
  });

  test('says per bot whether one of its reviews is on the head', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'copilot-pull-request-reviewer', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'CHANGES_REQUESTED', head),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('Bot', 'coderabbitai', 'COMMENTED', null),
        review('User', 'sQVe', 'COMMENTED', head),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'copilot-pull-request-reviewer', state: 'earlier-head' },
      { login: 'github-actions', state: 'this-head' },
      { login: 'coderabbitai', state: 'earlier-head' },
    ]);
  });

  test('reads a bot that is a requested reviewer as pending, whatever it reviewed before', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'copilot-pull-request-reviewer', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'COMMENTED', head),
        review('Bot', 'coderabbitai', 'COMMENTED', head),
      ]),
      reviewRequests: connection([
        reviewRequest('Bot', 'github-actions'),
        reviewRequest('Bot', 'new-bot'),
        reviewRequest('Bot', 'copilot-pull-request-reviewer'),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'copilot-pull-request-reviewer', state: 'pending' },
      { login: 'github-actions', state: 'pending' },
      { login: 'coderabbitai', state: 'this-head' },
      { login: 'new-bot', state: 'pending' },
    ]);
  });

  test('ignores a requested reviewer that is not a bot', () => {
    const facts = read({
      reviews: connection([]),
      reviewRequests: connection([
        reviewRequest('User', 'alice'),
        { requestedReviewer: { __typename: 'Team' } },
        { requestedReviewer: null },
      ]),
    });

    expect(facts.botReviews).toEqual([]);
  });

  test('reads that the pull request is a draft', () => {
    expect(read({ isDraft: true }).isDraft).toBe(true);
  });

  test('ignores a bot review that is not submitted and a review without an author', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'github-actions', 'PENDING', head),
        { state: 'COMMENTED', author: null, commit: { oid: head } },
      ]),
    });

    expect(facts.botReviews).toEqual([]);
  });

  test('lists the humans whose latest review requests changes', () => {
    const facts = read({
      latestOpinionatedReviews: connection([
        { state: 'CHANGES_REQUESTED', author: { __typename: 'User', login: 'alice' } },
        { state: 'APPROVED', author: { __typename: 'User', login: 'bob' } },
        { state: 'DISMISSED', author: { __typename: 'User', login: 'carol' } },
        { state: 'CHANGES_REQUESTED', author: { __typename: 'Bot', login: 'github-actions' } },
        { state: 'CHANGES_REQUESTED', author: null },
      ]),
    });

    expect(facts.changesRequestedBy).toEqual(['alice', 'ghost']);
  });

  test('reads the merge facts as gh reports them', () => {
    const facts = read({ mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' });

    expect({ mergeState: facts.mergeState, mergeable: facts.mergeable }).toEqual({
      mergeState: 'DIRTY',
      mergeable: 'CONFLICTING',
    });
  });

  test('passes on the error when gh fails', () => {
    const failure = new Error('gh: Could not resolve to a PullRequest with the number of 9999.');

    expect(() =>
      readPullRequest(9999, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });

  test.each([
    {
      name: 'output that is not JSON',
      output: 'not json',
      message: 'gh returned output that is not JSON',
    },
    {
      name: 'a JSON value that is not an object',
      output: '[]',
      message: 'gh returned an unexpected response: the response is not an object',
    },
    {
      name: 'no data',
      output: '{}',
      message: "gh returned an unexpected response: 'data' is not an object",
    },
    {
      name: 'no pull request',
      output: JSON.stringify({ data: { repository: { pullRequest: null } } }),
      message: "gh returned an unexpected response: 'pullRequest' is not an object",
    },
  ])('refuses $name', ({ output, message }) => {
    expect(() => readPullRequest(30, () => output)).toThrow(new Error(message));
  });

  test.each([
    {
      name: 'a head that is not a string',
      changes: { headRefOid: 42 },
      message: "gh returned an unexpected response: 'headRefOid' is not a string",
    },
    {
      name: 'a draft flag that is not a boolean',
      changes: { isDraft: 'no' },
      message: "gh returned an unexpected response: 'isDraft' is not a boolean",
    },
    {
      name: 'more review requests than one page holds',
      changes: { reviewRequests: connection([], true) },
      message:
        "gh returned more than 100 entries in 'reviewRequests', and fyr reads only the first 100",
    },
    {
      name: 'a requested reviewer that is not an object',
      changes: { reviewRequests: connection([{ requestedReviewer: 'copilot' }]) },
      message: "gh returned an unexpected response: 'requestedReviewer' is not an object or null",
    },
    {
      name: 'a requested bot without a login',
      changes: { reviewRequests: connection([{ requestedReviewer: { __typename: 'Bot' } }]) },
      message: "gh returned an unexpected response: 'login' is not a string",
    },
    {
      name: 'a merge state that is not a string',
      changes: { mergeStateStatus: null },
      message: "gh returned an unexpected response: 'mergeStateStatus' is not a string",
    },
    {
      name: 'a missing mergeable value',
      changes: { mergeable: undefined },
      message: "gh returned an unexpected response: 'mergeable' is not a string",
    },
    {
      name: 'a base branch that no longer exists',
      changes: { baseRef: null },
      message: 'the base branch no longer exists, so its required checks are unknown',
    },
    {
      name: 'a base branch that is not an object',
      changes: { baseRef: 'main' },
      message: "gh returned an unexpected response: 'baseRef' is not an object or null",
    },
    {
      name: 'threads without a page marker',
      changes: { reviewThreads: { nodes: [] } },
      message: "gh returned an unexpected response: 'pageInfo' is not an object",
    },
    {
      name: 'a page marker that is not a boolean',
      changes: { reviewThreads: { pageInfo: { hasNextPage: 'no' }, nodes: [] } },
      message: "gh returned an unexpected response: 'hasNextPage' is not a boolean",
    },
    {
      name: 'threads that are not a list',
      changes: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: {} } },
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
    },
    {
      name: 'a thread that is not an object',
      changes: { reviewThreads: connection([{ isResolved: true }, 'thread']) },
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
    },
    {
      name: 'a thread without its resolved flag',
      changes: { reviewThreads: connection([{}]) },
      message: "gh returned an unexpected response: 'isResolved' is not a boolean",
    },
    {
      name: 'more threads than one page holds',
      changes: { reviewThreads: connection([{ isResolved: true }], true) },
      message:
        "gh returned more than 100 entries in 'reviewThreads', and fyr reads only the first 100",
    },
    {
      name: 'more reviews than one page holds',
      changes: { reviews: connection([], true) },
      message: "gh returned more than 100 entries in 'reviews', and fyr reads only the first 100",
    },
    {
      name: 'more branch rules than one page holds',
      changes: { baseRef: { branchProtectionRule: null, rules: connection([], true) } },
      message: "gh returned more than 100 entries in 'rules', and fyr reads only the first 100",
    },
    {
      name: 'more reviewers with an opinion than one page holds',
      changes: { latestOpinionatedReviews: connection([], true) },
      message:
        "gh returned more than 100 entries in 'latestOpinionatedReviews', " +
        'and fyr reads only the first 100',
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
      message: "gh returned an unexpected response: 'conclusion' is not a string",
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
      message: "gh returned an unexpected response: 'databaseId' is not a number",
    },
    {
      name: 'a check run without its check suite',
      changes: {
        statusCheckRollup: {
          contexts: connection([checkRun('Check', 'QUEUED', null, { checkSuite: null })]),
        },
      },
      message: "gh returned an unexpected response: 'checkSuite' is not an object",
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
      message: "gh returned an unexpected response: 'app' is not an object or null",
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
      message: "gh returned an unexpected response: 'databaseId' is not a number or null",
    },
    {
      name: 'a check without its required flag',
      changes: {
        statusCheckRollup: {
          contexts: connection([checkRun('Check', 'QUEUED', null, { isRequired: undefined })]),
        },
      },
      message: "gh returned an unexpected response: 'isRequired' is not a boolean",
    },
    {
      name: 'a required check rule that is not a list',
      changes: {
        baseRef: {
          branchProtectionRule: null,
          rules: connection([{ parameters: { requiredStatusChecks: 'Check' } }]),
        },
      },
      message:
        "gh returned an unexpected response: 'requiredStatusChecks' is not a list of objects",
    },
    {
      name: 'a required check whose app is not a number',
      changes: {
        baseRef: {
          branchProtectionRule: null,
          rules: connection([
            {
              parameters: { requiredStatusChecks: [{ context: 'Check', integrationId: '15368' }] },
            },
          ]),
        },
      },
      message: "gh returned an unexpected response: 'integrationId' is not a number or null",
    },
    {
      name: 'branch protection checks that are not a list',
      changes: {
        baseRef: {
          branchProtectionRule: { requiredStatusChecks: null },
          rules: connection([]),
        },
      },
      message:
        "gh returned an unexpected response: 'requiredStatusChecks' is not a list of objects",
    },
    {
      name: 'a branch protection check without a name',
      changes: {
        baseRef: {
          branchProtectionRule: { requiredStatusChecks: [{ app: null }] },
          rules: connection([]),
        },
      },
      message: "gh returned an unexpected response: 'context' is not a string",
    },
    {
      name: 'a branch protection check whose app is not an object',
      changes: {
        baseRef: {
          branchProtectionRule: { requiredStatusChecks: [{ context: 'Check', app: 15_368 }] },
          rules: connection([]),
        },
      },
      message: "gh returned an unexpected response: 'app' is not an object or null",
    },
    {
      name: 'a review whose commit is not an object',
      changes: {
        reviews: connection([
          review('Bot', 'github-actions', 'COMMENTED', head),
          {
            state: 'COMMENTED',
            author: { __typename: 'Bot', login: 'github-actions' },
            commit: 'abc',
          },
        ]),
      },
      message: "gh returned an unexpected response: 'commit' is not an object or null",
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new Error(message));
  });
});

describe('findBranchPullRequest', () => {
  test('asks gh for the open pull requests of the current branch', () => {
    const calls: string[][] = [];

    findBranchPullRequest((ghArguments) => {
      calls.push(ghArguments);

      return makeBranchResponse([31]);
    });

    expect(calls).toEqual([
      [
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-F',
        'branch={branch}',
        '-f',
        [
          'query=query($owner: String!, $name: String!, $branch: String!) {',
          '  repository(owner: $owner, name: $name) {',
          '    pullRequests(headRefName: $branch, states: OPEN, first: 100) {',
          '      pageInfo { hasNextPage }',
          '      nodes { number isCrossRepository }',
          '    }',
          '  }',
          '}',
        ].join('\n'),
      ],
    ]);
  });

  test('returns the number of the only open pull request of the branch', () => {
    expect(findBranchPullRequest(() => makeBranchResponse([31]))).toBe(31);
  });

  test('ignores pull requests that forks opened from a branch of the same name', () => {
    expect(findBranchPullRequest(() => makeBranchResponse([31], [7, 9]))).toBe(31);
  });

  test.each([
    { name: 'no open pull request', forkNumbers: [] },
    { name: 'only pull requests from forks', forkNumbers: [7, 9] },
  ])('refuses a branch with $name', ({ forkNumbers }) => {
    expect(() => findBranchPullRequest(() => makeBranchResponse([], forkNumbers))).toThrow(
      new Error(
        'no open pull request from this repository has the current branch as its head; ' +
          'pass a pull request number',
      ),
    );
  });

  test('refuses a branch that is the head of several open pull requests', () => {
    expect(() => findBranchPullRequest(() => makeBranchResponse([12, 15], [7]))).toThrow(
      new Error(
        'the open pull requests #12 and #15 both have the current branch as their head; ' +
          'pass a pull request number',
      ),
    );
  });

  test.each([
    {
      name: 'output that is not JSON',
      output: 'not json',
      message: 'gh returned output that is not JSON',
    },
    {
      name: 'no repository',
      output: JSON.stringify({ data: {} }),
      message: "gh returned an unexpected response: 'repository' is not an object",
    },
    {
      name: 'pull requests that are not a list',
      output: JSON.stringify({
        data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: null } } },
      }),
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
    },
    {
      name: 'more pull requests than one page holds',
      output: JSON.stringify({ data: { repository: { pullRequests: connection([], true) } } }),
      message:
        "gh returned more than 100 entries in 'pullRequests', and fyr reads only the first 100",
    },
    {
      name: 'a pull request number that is not a number',
      output: JSON.stringify({
        data: {
          repository: {
            pullRequests: connection([{ number: '31', isCrossRepository: false }]),
          },
        },
      }),
      message: "gh returned an unexpected response: 'number' is not a number",
    },
    {
      name: 'a pull request without its fork flag',
      output: JSON.stringify({
        data: { repository: { pullRequests: connection([{ number: 31 }]) } },
      }),
      message: "gh returned an unexpected response: 'isCrossRepository' is not a boolean",
    },
  ])('refuses $name', ({ output, message }) => {
    expect(() => findBranchPullRequest(() => output)).toThrow(new Error(message));
  });
});

describe('runGhProcess', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('runs gh with each argument as given and returns what it prints', () => {
    vi.stubEnv('PATH', makeGhExecutable(String.raw`printf '<%s>\n' "$@"`));

    const output = runGhProcess(['api', 'query=a b; echo $HOME', '{owner}']);

    expect(output).toBe('<api>\n<query=a b; echo $HOME>\n<{owner}>\n');
  });

  test('returns output larger than the default buffer of a child process', () => {
    vi.stubEnv(
      'PATH',
      makeGhExecutable('/usr/bin/head -c 2000000 /dev/zero | /usr/bin/tr "\\0" "x"'),
    );

    expect(runGhProcess([])).toHaveLength(2_000_000);
  });

  test('throws with what gh wrote to stderr when gh fails', () => {
    vi.stubEnv(
      'PATH',
      makeGhExecutable('echo "partial"; echo "gh: Not Found (HTTP 404)" >&2; exit 1'),
    );

    expect(() => runGhProcess(['api'])).toThrow(new Error('gh: Not Found (HTTP 404)'));
  });

  test('throws with the exit status when gh fails without writing to stderr', () => {
    vi.stubEnv('PATH', makeGhExecutable('exit 4'));

    expect(() => runGhProcess(['api'])).toThrow(new Error('gh exited with status 4'));
  });

  test('throws with the spawn error when gh is not installed', () => {
    vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-gh-'));

    expect(() => runGhProcess(['api'])).toThrow(
      new Error('gh could not start: spawnSync gh ENOENT'),
    );
  });
});
