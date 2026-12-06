import { afterEach, describe, expect, test, vi } from 'vitest';

import { makeGhExecutable } from '../../../../tests/ghExecutable.ts';
import {
  actionsAppId,
  appChecksRule,
  baseHead,
  baseTarget,
  checkRun,
  comment,
  connection,
  earlierHead,
  head,
  makeBranchResponse,
  makePullRequestResponse,
  makeRepositoryResponse,
  protectedCheck,
  protection,
  pullRequestId,
  pullRequestUrl,
  repository,
  requiredChecksRule,
  review,
  reviewRequest,
  statusContext,
  thread,
  threadComment,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import {
  findBranchPullRequest,
  findBranchPullRequestOf,
  findRepository,
  GhExitError,
  listBaseChanges,
  listenForEvents,
  readPullRequest,
  readWatchedPullRequest,
  runGhProcess,
} from './gh.ts';
import type { BaseChanges, PullRequestFacts } from './gh.ts';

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
      { login: 'copilot-pull-request-reviewer', state: 'earlier-head', reviewIdsOnHead: [] },
      {
        login: 'github-actions',
        state: 'this-head',
        reviewIdsOnHead: [`review-github-actions-CHANGES_REQUESTED-${head}`],
      },
      { login: 'coderabbitai', state: 'earlier-head', reviewIdsOnHead: [] },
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
      { login: 'copilot-pull-request-reviewer', state: 'pending', reviewIdsOnHead: [] },
      {
        login: 'github-actions',
        state: 'pending',
        reviewIdsOnHead: [`review-github-actions-COMMENTED-${head}`],
      },
      {
        login: 'coderabbitai',
        state: 'this-head',
        reviewIdsOnHead: [`review-coderabbitai-COMMENTED-${head}`],
      },
      { login: 'new-bot', state: 'pending', reviewIdsOnHead: [] },
    ]);
  });

  test('names each review of the head that a bot submitted, in the order of GitHub', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'github-actions', 'COMMENTED', head),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'PENDING', head),
        review('Bot', 'github-actions', 'APPROVED', head),
      ]),
    });

    expect(facts.botReviews).toEqual([
      {
        login: 'github-actions',
        state: 'this-head',
        reviewIdsOnHead: [
          `review-github-actions-COMMENTED-${head}`,
          `review-github-actions-APPROVED-${head}`,
        ],
      },
    ]);
  });

  test('counts no review that GitHub makes to hold a reply of a bot as a review of that bot', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        { ...review('Bot', 'github-actions', 'COMMENTED', head), id: 'review-of-reply' },
        { ...review('Bot', 'coderabbitai', 'COMMENTED', head), id: 'review-of-other-reply' },
      ]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', 'github-actions', 'thread-1', 'review-of-reply'),
          threadComment('reply-2', 'coderabbitai', 'thread-1', 'review-of-other-reply'),
        ]),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'github-actions', state: 'earlier-head', reviewIdsOnHead: [] },
    ]);
  });

  test('counts a review of a bot that holds a reply and has a summary', () => {
    const summary = { id: 'review-1', body: 'See my reply.' };

    const facts = read({
      reviews: connection([{ ...review('Bot', 'github-actions', 'COMMENTED', head), ...summary }]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', 'github-actions', 'thread-1', 'review-1'),
        ]),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'github-actions', state: 'this-head', reviewIdsOnHead: ['review-1'] },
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
        { id: 'review-ghost', state: 'COMMENTED', body: '', author: null, commit: { oid: head } },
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

  test('lists the comments, submitted reviews and thread replies of others, in that order', () => {
    const facts = read({
      comments: { nodes: [comment('comment-1', 'alice'), comment('comment-2', null)] },
      reviews: connection([
        review('User', 'alice', 'CHANGES_REQUESTED', head),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('User', 'bob', 'PENDING', head),
        { id: 'review-ghost', state: 'APPROVED', body: '', author: null, commit: null },
      ]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'alice', null),
          threadComment('reply-1', 'bob', 'thread-1'),
        ]),
        thread(true, [threadComment('reply-2', null, 'thread-2')]),
      ]),
    });

    expect(facts.activityByOthers).toEqual([
      { kind: 'comment', id: 'comment-1', login: 'alice' },
      { kind: 'comment', id: 'comment-2', login: 'ghost' },
      {
        kind: 'review',
        id: `review-alice-CHANGES_REQUESTED-${head}`,
        login: 'alice',
        state: 'CHANGES_REQUESTED',
      },
      {
        kind: 'review',
        id: `review-github-actions-COMMENTED-${earlierHead}`,
        login: 'github-actions',
        state: 'COMMENTED',
      },
      { kind: 'review', id: 'review-ghost', login: 'ghost', state: 'APPROVED' },
      { kind: 'reply', id: 'reply-1', login: 'bob' },
      { kind: 'reply', id: 'reply-2', login: 'ghost' },
    ]);
  });

  test('lists a reply once, without the review that GitHub makes to hold it', () => {
    const facts = read({
      reviews: connection([
        { ...review('User', 'alice', 'COMMENTED', head), id: 'review-of-reply' },
        { ...review('User', 'bob', 'COMMENTED', head), id: 'review-of-replies', body: ' \n' },
      ]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', 'alice', 'thread-1', 'review-of-reply'),
          threadComment('reply-2', 'bob', 'thread-1', 'review-of-replies'),
        ]),
        thread(false, [threadComment('reply-3', 'bob', 'thread-2', 'review-of-replies')]),
      ]),
    });

    expect(facts.activityByOthers).toEqual([
      { kind: 'reply', id: 'reply-1', login: 'alice' },
      { kind: 'reply', id: 'reply-2', login: 'bob' },
      { kind: 'reply', id: 'reply-3', login: 'bob' },
    ]);
  });

  test.each([
    {
      name: 'also starts a thread',
      state: 'COMMENTED',
      comments: [
        threadComment('reply-1', 'alice', 'thread-1', 'review-1'),
        threadComment('thread-2', 'alice', null, 'review-1'),
      ],
    },
    {
      name: 'approves',
      state: 'APPROVED',
      comments: [threadComment('reply-1', 'alice', 'thread-1', 'review-1')],
    },
    {
      name: 'requests changes',
      state: 'CHANGES_REQUESTED',
      comments: [threadComment('reply-1', 'alice', 'thread-1', 'review-1')],
    },
    {
      name: 'has a summary',
      state: 'COMMENTED',
      body: 'See my replies.',
      comments: [threadComment('reply-1', 'alice', 'thread-1', 'review-1')],
    },
  ])('lists a review that holds a reply and $name beside the reply', (row) => {
    const { state, comments, body = '' } = row;

    const facts = read({
      reviews: connection([{ ...review('User', 'alice', state, head), id: 'review-1', body }]),
      reviewThreads: connection(comments.map((entry) => thread(false, [entry]))),
    });

    expect(facts.activityByOthers).toEqual([
      { kind: 'review', id: 'review-1', login: 'alice', state },
      { kind: 'reply', id: 'reply-1', login: 'alice' },
    ]);
  });

  test('leaves out what the author and the signed-in user wrote', () => {
    const output = makePullRequestResponse(
      {
        author: { login: 'author' },
        comments: {
          nodes: [
            comment('comment-1', 'author'),
            comment('comment-2', 'viewer'),
            comment('comment-3', 'alice'),
          ],
        },
        reviews: connection([
          review('User', 'author', 'COMMENTED', head),
          review('User', 'viewer', 'COMMENTED', head),
        ]),
        reviewThreads: connection([
          thread(false, [
            threadComment('reply-1', 'author', 'thread-1'),
            threadComment('reply-2', 'viewer', 'thread-1'),
          ]),
        ]),
      },
      'viewer',
    );

    const facts = readPullRequest(30, () => output);

    expect(facts.activityByOthers).toEqual([{ kind: 'comment', id: 'comment-3', login: 'alice' }]);
  });

  test('counts the writing of a deleted account as that of another when the author exists', () => {
    const facts = read({
      comments: { nodes: [comment('comment-1', null)] },
      reviews: connection([]),
    });

    expect(facts.activityByOthers).toEqual([{ kind: 'comment', id: 'comment-1', login: 'ghost' }]);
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
      name: 'an author that is not an object',
      changes: { author: 'sQVe' },
      message: "gh returned an unexpected response: 'author' is not an object or null",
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
      name: 'comments that are not an object',
      changes: { comments: [] },
      message: "gh returned an unexpected response: 'comments' is not an object",
    },
    {
      name: 'comments that are not a list',
      changes: { comments: { nodes: null } },
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
    },
    {
      name: 'a comment without an ID',
      changes: { comments: { nodes: [{ author: { login: 'alice' } }] } },
      message: "gh returned an unexpected response: 'id' is not a string",
    },
    {
      name: 'a comment whose author has no login',
      changes: { comments: { nodes: [{ id: 'comment-1', author: {} }] } },
      message: "gh returned an unexpected response: 'login' is not a string",
    },
    {
      name: 'a review without an ID',
      changes: {
        reviews: connection([
          {
            state: 'COMMENTED',
            body: '',
            author: { __typename: 'User', login: 'alice' },
            commit: null,
          },
        ]),
      },
      message: "gh returned an unexpected response: 'id' is not a string",
    },
    {
      name: 'a thread without comments',
      changes: { reviewThreads: connection([{ isResolved: true }]) },
      message: "gh returned an unexpected response: 'comments' is not an object",
    },
    {
      name: 'a thread comment whose earlier comment is not an object',
      changes: {
        reviewThreads: connection([
          thread(true, [{ id: 'reply-1', author: null, replyTo: 'thread-1' }]),
        ]),
      },
      message: "gh returned an unexpected response: 'replyTo' is not an object or null",
    },
    {
      name: 'a review whose summary is not a string',
      changes: {
        reviews: connection([{ ...review('User', 'alice', 'APPROVED', head), body: null }]),
      },
      message: "gh returned an unexpected response: 'body' is not a string",
    },
    {
      name: 'a thread comment whose review is not an object',
      changes: {
        reviewThreads: connection([
          thread(true, [
            { ...threadComment('reply-1', 'alice', 'thread-1'), pullRequestReview: 7 },
          ]),
        ]),
      },
      message: "gh returned an unexpected response: 'pullRequestReview' is not an object or null",
    },
    {
      name: 'a thread comment whose review has no ID',
      changes: {
        reviewThreads: connection([
          thread(true, [
            { ...threadComment('reply-1', 'alice', 'thread-1'), pullRequestReview: {} },
          ]),
        ]),
      },
      message: "gh returned an unexpected response: 'id' is not a string",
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
      changes: { reviewThreads: connection([thread(true), 'thread']) },
      message: "gh returned an unexpected response: 'nodes' is not a list of objects",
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
      name: 'more reviews than one page holds',
      changes: { reviews: connection([], true) },
      message: "gh returned more than 100 entries in 'reviews', and fyr reads only the first 100",
    },
    {
      name: 'more branch rules than one page holds',
      changes: {
        baseRef: { target: baseTarget, branchProtectionRule: null, rules: connection([], true) },
      },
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
    {
      name: 'a review whose commit is not an object',
      changes: {
        reviews: connection([
          review('Bot', 'github-actions', 'COMMENTED', head),
          { ...review('Bot', 'github-actions', 'COMMENTED', head), commit: 'abc' },
        ]),
      },
      message: "gh returned an unexpected response: 'commit' is not an object or null",
    },
    {
      name: 'a review that is not submitted whose commit is not an object',
      changes: {
        reviews: connection([
          { ...review('Bot', 'github-actions', 'PENDING', head), commit: 'abc' },
        ]),
      },
      message: "gh returned an unexpected response: 'commit' is not an object or null",
    },
    {
      name: 'a review that only holds a reply whose commit is not an object',
      changes: {
        reviews: connection([
          {
            ...review('Bot', 'github-actions', 'COMMENTED', head),
            id: 'review-of-reply',
            commit: 'abc',
          },
        ]),
        reviewThreads: connection([
          thread(false, [
            threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
            threadComment('reply-1', 'github-actions', 'thread-1', 'review-of-reply'),
          ]),
        ]),
      },
      message: "gh returned an unexpected response: 'commit' is not an object or null",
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

describe('GhExitError', () => {
  test('carries its own name, the message and the exit status of gh', () => {
    const failure = new GhExitError('gh: Not Found (HTTP 404)', 1);

    expect(String(failure)).toBe('GhExitError: gh: Not Found (HTTP 404)');
    expect(failure.exitStatus).toBe(1);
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

    expect(() => runGhProcess(['api'])).toThrow(new GhExitError('gh: Not Found (HTTP 404)', 1));
  });

  test('throws with the exit status when gh fails without writing to stderr', () => {
    vi.stubEnv('PATH', makeGhExecutable('exit 4'));

    expect(() => runGhProcess(['api'])).toThrow(new GhExitError('gh exited with status 4', 4));
  });

  test('throws with the spawn error when gh is not installed', () => {
    vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-gh-'));

    expect(() => runGhProcess(['api'])).toThrow(
      new Error('gh could not start: spawnSync gh ENOENT'),
    );
  });
});

const compare = (comparison: unknown): BaseChanges =>
  listBaseChanges(repository, earlierHead, baseHead, () => JSON.stringify(comparison));

const forwardCompare = ['api', `repos/sQVe/fyr/compare/${earlierHead}...${baseHead}?per_page=1`];

const backwardCompare = ['api', `repos/sQVe/fyr/compare/${baseHead}...${earlierHead}?per_page=1`];

const compareInTurn = (comparisons: unknown[]): { changes: BaseChanges; calls: string[][] } => {
  const calls: string[][] = [];
  const remaining = [...comparisons];

  const changes = listBaseChanges(repository, earlierHead, baseHead, (ghArguments) => {
    calls.push(ghArguments);

    const comparison = remaining.shift();

    if (comparison instanceof Error) {
      throw comparison;
    }

    return JSON.stringify(comparison);
  });

  return { changes, calls };
};

describe('listBaseChanges', () => {
  test.each(['ahead', 'identical'])(
    'asks gh once to compare two heads of the base branch when the new one is %s, with one commit a page',
    (status) => {
      const { calls } = compareInTurn([{ status, files: [] }]);

      expect(calls).toEqual([forwardCompare]);
    },
  );

  test('lists each file that changed between the heads, a renamed one under both of its names', () => {
    const files = compare({
      status: 'ahead',
      files: [
        { filename: 'src/cli.ts', status: 'modified' },
        { filename: 'docs/guide.md', previous_filename: 'docs/development.md', status: 'renamed' },
      ],
    });

    expect(files).toEqual({
      outcome: 'listed',
      files: ['src/cli.ts', 'docs/guide.md', 'docs/development.md'],
    });
  });

  test('lists no file when the heads differ in none', () => {
    expect(compare({ status: 'identical', files: [] })).toEqual({ outcome: 'listed', files: [] });
  });

  test.each(['behind', 'diverged'])(
    'also lists the files of the commits that the base branch lost when the new head is %s',
    (status) => {
      const { changes, calls } = compareInTurn([
        { status, files: [{ filename: 'src/cli.ts' }] },
        {
          status: 'ahead',
          files: [
            { filename: 'docs/guide.md', previous_filename: 'docs/development.md' },
            { filename: 'src/cli.ts' },
          ],
        },
      ]);

      expect(calls).toEqual([forwardCompare, backwardCompare]);

      expect(changes).toEqual({
        outcome: 'listed',
        files: ['src/cli.ts', 'docs/guide.md', 'docs/development.md'],
      });
    },
  );

  test('says that the files are unknown when gh exits with a status of its own', () => {
    const { changes } = compareInTurn([new GhExitError('gh: Not Found (HTTP 404)', 1)]);

    expect(changes).toEqual({ outcome: 'unknown' });
  });

  test('says that the files are unknown when gh fails the compare of the commits that the base branch lost', () => {
    const { changes } = compareInTurn([
      { status: 'behind', files: [{ filename: 'src/cli.ts' }] },
      new GhExitError('gh: Not Found (HTTP 404)', 1),
    ]);

    expect(changes).toEqual({ outcome: 'unknown' });
  });

  test.each([
    { name: 'gh could not start', failure: new Error('gh could not start: spawn gh ENOENT') },
    { name: 'gh ended without an exit status', failure: new GhExitError('gh was killed', null) },
  ])('passes on the failure when $name', ({ failure }) => {
    expect(() => compareInTurn([failure])).toThrow(failure);
  });

  test('says that the files are unknown when gh prints output that is not JSON', () => {
    const changes = listBaseChanges(repository, earlierHead, baseHead, () => 'Not Found');

    expect(changes).toEqual({ outcome: 'unknown' });
  });

  test.each([
    { name: 'a response that is not an object', comparison: ['src/cli.ts'] },
    { name: 'a response without files', comparison: { status: 'ahead', commits: [] } },
    { name: 'a response without a status', comparison: { files: [] } },
    { name: 'a status that it does not know', comparison: { status: 'unrelated', files: [] } },
    { name: 'a status in other letters', comparison: { status: 'Ahead', files: [] } },
    { name: 'a file without a name', comparison: { status: 'ahead', files: [{}] } },
    {
      name: 'an earlier name that is not a string',
      comparison: { status: 'ahead', files: [{ filename: 'src/cli.ts', previous_filename: null }] },
    },
  ])('says that the files are unknown when gh prints $name', ({ comparison }) => {
    expect(compare(comparison)).toEqual({ outcome: 'unknown' });
  });
});

describe('findRepository', () => {
  test('asks gh once which repository it uses', () => {
    const calls: string[][] = [];

    findRepository((ghArguments) => {
      calls.push(ghArguments);

      return makeRepositoryResponse();
    });

    expect(calls).toEqual([
      [
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-f',
        [
          'query=query($owner: String!, $name: String!) {',
          '  repository(owner: $owner, name: $name) {',
          '    owner { login }',
          '    name',
          '  }',
          '}',
        ].join('\n'),
      ],
    ]);
  });

  test('returns the owner and the name as GitHub writes them', () => {
    const output = JSON.stringify({
      data: { repository: { owner: { login: 'sQVe' }, name: 'Fyr.next' } },
    });

    expect(findRepository(() => output)).toEqual({ owner: 'sQVe', name: 'Fyr.next' });
  });

  test.each([
    {
      name: 'no repository',
      data: { repository: null },
      message: "gh returned an unexpected response: 'repository' is not an object",
    },
    {
      name: 'a repository without an owner',
      data: { repository: { owner: null, name: 'fyr' } },
      message: "gh returned an unexpected response: 'owner' is not an object",
    },
    {
      name: 'an owner without a login',
      data: { repository: { owner: {}, name: 'fyr' } },
      message: "gh returned an unexpected response: 'login' is not a string",
    },
    {
      name: 'a repository without a name',
      data: { repository: { owner: { login: 'sQVe' } } },
      message: "gh returned an unexpected response: 'name' is not a string",
    },
  ])('refuses $name', ({ data, message }) => {
    expect(() => findRepository(() => JSON.stringify({ data }))).toThrow(new Error(message));
  });
});
