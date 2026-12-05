import { describe, expect, test } from 'vitest';

import { read } from '../../../../tests/pullRequestFacts.ts';
import {
  actionsAppId,
  appChecksRule,
  baseHead,
  baseTarget,
  checkRun,
  connection,
  head,
  makeBranchResponse,
  makePullRequestResponse,
  protectedCheck,
  protection,
  pullRequestId,
  pullRequestUrl,
  repository,
  requiredChecksRule,
  statusContext,
  thread,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import {
  findBranchPullRequest,
  findBranchPullRequestOf,
  GhExitError,
  listenForEvents,
  readPullRequest,
  readWatchedPullRequest,
} from './gh.ts';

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
          '  viewer { login }',
          '  repository(owner: $owner, name: $name) {',
          '    pullRequest(number: $number) {',
          '      id',
          '      url',
          '      state',
          '      author { login }',
          '      headRefOid',
          '      isDraft',
          '      mergeable',
          '      mergeStateStatus',
          '      baseRef {',
          '        target { oid }',
          '        branchProtectionRule {',
          '          requiresStrictStatusChecks',
          '          requiredStatusChecks { context app { databaseId } }',
          '        }',
          '        rules(first: 100) {',
          '          pageInfo { hasNextPage }',
          '          nodes {',
          '            parameters {',
          '              ... on RequiredStatusChecksParameters {',
          '                strictRequiredStatusChecksPolicy',
          '                requiredStatusChecks { context integrationId }',
          '              }',
          '            }',
          '          }',
          '        }',
          '      }',
          '      files(first: 100) {',
          '        nodes { path }',
          '      }',
          '      comments(last: 100) {',
          '        nodes { id author { login } }',
          '      }',
          '      reviewThreads(first: 100) {',
          '        pageInfo { hasNextPage }',
          '        nodes {',
          '          isResolved',
          '          comments(last: 100) {',
          '            nodes { id author { login } replyTo { id } pullRequestReview { id } }',
          '          }',
          '        }',
          '      }',
          '      reviews(first: 100) {',
          '        pageInfo { hasNextPage }',
          '        nodes {',
          '          id',
          '          state',
          '          body',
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
      reviewThreads: connection([thread(true), thread(false), thread(false)]),
    });

    expect(facts).toEqual({
      id: pullRequestId,
      url: pullRequestUrl,
      state: 'open',
      head,
      baseHead,
      changedFiles: ['src/cli.ts', 'docs/development.md'],
      isDraft: false,
      checks: [
        { name: 'Check', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'review / OCR review', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'Dependency review', state: 'failed', isRequired: false, appId: actionsAppId },
      ],
      missingCheckNames: [],
      botReviews: [
        {
          login: 'copilot-pull-request-reviewer',
          state: 'this-head',
          reviewIdsOnHead: [`review-copilot-pull-request-reviewer-COMMENTED-${head}`],
        },
      ],
      unresolvedThreads: 2,
      changesRequestedBy: [],
      mergeState: 'CLEAN',
      mergeable: 'MERGEABLE',
      requiresUpToDateBranch: false,
      activityByOthers: [
        {
          kind: 'review',
          id: `review-copilot-pull-request-reviewer-COMMENTED-${head}`,
          login: 'copilot-pull-request-reviewer',
          state: 'COMMENTED',
        },
      ],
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

  test('lists a required check once when two rules name it and none reported', () => {
    const facts = read({
      baseRef: {
        target: baseTarget,
        branchProtectionRule: protection([protectedCheck('Check')]),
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

  test('reads that the pull request is a draft', () => {
    expect(read({ isDraft: true }).isDraft).toBe(true);
  });

  test.each([
    { reported: 'OPEN', state: 'open' },
    { reported: 'MERGED', state: 'merged' },
    { reported: 'CLOSED', state: 'closed' },
  ])('reads a pull request that GitHub reports as $reported as $state', ({ reported, state }) => {
    expect(read({ state: reported }).state).toBe(state);
  });

  test.each([
    { reported: 'MERGED', state: 'merged' },
    { reported: 'CLOSED', state: 'closed' },
  ])(
    'reads for a watcher a pull request that is $state and whose base branch is gone, with no rule',
    ({ reported, state }) => {
      const output = makePullRequestResponse({ state: reported, baseRef: null });
      const facts = readWatchedPullRequest(repository, 30, () => output);

      expect(facts.state).toBe(state);
      expect(facts.baseHead).toBeUndefined();
      expect(facts.requiresUpToDateBranch).toBe(false);
      expect(facts.missingCheckNames).toEqual([]);

      expect(facts.checks).toEqual([
        { name: 'Check', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'review / OCR review', state: 'passed', isRequired: true, appId: actionsAppId },
        { name: 'Dependency review', state: 'failed', isRequired: false, appId: actionsAppId },
      ]);
    },
  );

  test('reads the commit that the base branch points at', () => {
    expect(read().baseHead).toBe(baseHead);
  });

  test('lists the files that the pull request changes', () => {
    const files = { nodes: [{ path: 'src/core/pr/gh.ts' }, { path: 'README.md' }] };

    expect(read({ files }).changedFiles).toEqual(['src/core/pr/gh.ts', 'README.md']);
  });

  test('knows no files when GitHub has no list of them', () => {
    expect(read({ files: null }).changedFiles).toBeUndefined();
  });

  test('lists no file of a pull request that changes none', () => {
    expect(read({ files: { nodes: [] } }).changedFiles).toEqual([]);
  });

  test('refuses for a watcher an open pull request whose base branch is gone', () => {
    const output = makePullRequestResponse({ baseRef: null });

    expect(() => readWatchedPullRequest(repository, 30, () => output)).toThrow(
      new Error('the base branch no longer exists, so its required checks are unknown'),
    );
  });

  test('asks gh for a watcher for the pull request of the repository that the watcher names', () => {
    const calls: string[][] = [];

    readWatchedPullRequest(repository, 30, (ghArguments) => {
      calls.push(ghArguments);

      return makePullRequestResponse();
    });

    expect(calls).toEqual([
      [
        'api',
        'graphql',
        '-f',
        'owner=sQVe',
        '-f',
        'name=fyr',
        '-F',
        'number=30',
        '-f',
        expect.stringMatching(/^query=query\(\$owner: String!, \$name: String!, \$number: Int!\)/u),
      ],
    ]);
  });

  test('reads for a watcher what it reads otherwise', () => {
    const output = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });

    expect(readWatchedPullRequest(repository, 30, () => output)).toEqual(
      readPullRequest(30, () => output),
    );
  });

  test('reads the address of the pull request', () => {
    const url = 'https://github.com/sQVe/fyr/pull/31';

    expect(read({ url }).url).toBe(url);
  });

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
      message: "gh returned an unexpected response: 'target' is not an object",
    },
    {
      name: 'a base branch whose commit has no ID',
      changes: { baseRef: { target: {}, branchProtectionRule: null, rules: connection([]) } },
      message: "gh returned an unexpected response: 'oid' is not a string",
    },
    {
      name: 'a list of files that is not an object',
      changes: { files: 'src/cli.ts' },
      message: "gh returned an unexpected response: 'files' is not an object or null",
    },
    {
      name: 'a file without a path',
      changes: { files: { nodes: [{}] } },
      message: "gh returned an unexpected response: 'path' is not a string",
    },
    {
      name: 'a base branch that is not an object',
      changes: { baseRef: 'main' },
      message: "gh returned an unexpected response: 'baseRef' is not an object or null",
    },
    {
      name: 'an ID that is not a string',
      changes: { id: 30 },
      message: "gh returned an unexpected response: 'id' is not a string",
    },
    {
      name: 'an address that is not a string',
      changes: { url: null },
      message: "gh returned an unexpected response: 'url' is not a string",
    },
    {
      name: 'a state that is not a string',
      changes: { state: null },
      message: "gh returned an unexpected response: 'state' is not a string",
    },
    {
      name: 'a state it does not know',
      changes: { state: 'LOCKED' },
      message: "gh returned an unknown pull request state: 'LOCKED'",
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
      message: "gh returned an unexpected response: 'requiresStrictStatusChecks' is not a boolean",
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
        "gh returned an unexpected response: 'strictRequiredStatusChecksPolicy' is not a boolean",
    },
    {
      name: 'a thread without its resolved flag',
      changes: { reviewThreads: connection([{ comments: { nodes: [] } }]) },
      message: "gh returned an unexpected response: 'isResolved' is not a boolean",
    },
    {
      name: 'more threads than one page holds',
      changes: { reviewThreads: connection([thread(true)], true) },
      message:
        "gh returned more than 100 entries in 'reviewThreads', and fyr reads only the first 100",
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
          target: baseTarget,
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
          target: baseTarget,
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
          target: baseTarget,
          branchProtectionRule: protection(null),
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
          target: baseTarget,
          branchProtectionRule: protection([{ app: null }]),
          rules: connection([]),
        },
      },
      message: "gh returned an unexpected response: 'context' is not a string",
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
      message: "gh returned an unexpected response: 'app' is not an object or null",
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new Error(message));
  });

  test('refuses a response that does not name the signed-in user', () => {
    const output = makePullRequestResponse().replace('"viewer":{"login":"sQVe"}', '"viewer":null');

    expect(() => readPullRequest(30, () => output)).toThrow(
      new Error("gh returned an unexpected response: 'viewer' is not an object"),
    );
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

  test('asks gh for the open pull requests of the current branch in the repository that it is given', () => {
    const calls: string[][] = [];

    const number = findBranchPullRequestOf(repository, (ghArguments) => {
      calls.push(ghArguments);

      return makeBranchResponse([31]);
    });

    expect(number).toBe(31);

    expect(calls).toEqual([
      [
        'api',
        'graphql',
        '-f',
        'owner=sQVe',
        '-f',
        'name=fyr',
        '-F',
        'branch={branch}',
        '-f',
        expect.stringMatching(
          /^query=query\(\$owner: String!, \$name: String!, \$branch: String!\)/u,
        ),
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

describe('listenForEvents', () => {
  test('asks gh to wait for the next event of the pull request, up to the timeout', () => {
    const calls: string[][] = [];

    const result = listenForEvents(pullRequestUrl, 60, (ghArguments) => {
      calls.push(ghArguments);

      return '{"type":"com.github.pull_request.head.changed.v1"}\n';
    });

    expect(result).toEqual({ outcome: 'event' });

    expect(calls).toEqual([
      [
        'event',
        'listen',
        '--resource',
        pullRequestUrl,
        '--event',
        [
          'com.github.pull_request.review.submitted.v1',
          'com.github.pull_request.state.changed.v1',
          'com.github.pull_request.head.changed.v1',
          'com.github.pull_request.merge_conflict.v1',
          'com.github.pull_request.check_suite.status.changed.v1',
        ].join(','),
        '--timeout',
        '60s',
      ],
    ]);
  });

  test('reports a timeout when gh exits with status 8', () => {
    const result = listenForEvents(pullRequestUrl, 60, () => {
      throw new GhExitError('Timed out waiting for events.', 8);
    });

    expect(result).toEqual({ outcome: 'timeout' });
  });

  test.each([
    {
      name: 'gh exits with another status',
      failure: new GhExitError('unknown command "event"', 1),
    },
    { name: 'a signal ends gh', failure: new GhExitError('gh exited with status null', null) },
    { name: 'gh does not start', failure: new Error('gh could not start: spawnSync gh ENOENT') },
  ])('reports a failure with its message when $name', ({ failure }) => {
    const result = listenForEvents(pullRequestUrl, 60, () => {
      throw failure;
    });

    expect(result).toEqual({ outcome: 'failed', message: failure.message });
  });

  test('reports a failure that is not an error as text', () => {
    const result = listenForEvents(pullRequestUrl, 60, () => {
      // Throws the string `stopped`, so the failure is no `Error`.
      AbortSignal.abort('stopped').throwIfAborted();

      return '';
    });

    expect(result).toEqual({ outcome: 'failed', message: 'stopped' });
  });
});
