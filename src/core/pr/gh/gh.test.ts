import { describe, expect, test } from 'vitest';

import { read } from '../../../../tests/pullRequestFacts.ts';
import {
  actionsAppId,
  appChecksRule,
  baseHead,
  baseTarget,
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
  thread,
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
