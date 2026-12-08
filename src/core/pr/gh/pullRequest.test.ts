import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { parseFacts, read } from '../../../../tests/pullRequestFacts.ts';
import {
  actionsAppId,
  appChecksRule,
  baseHead,
  baseTarget,
  connection,
  head,
  makePullRequestResponse,
  protectedCheck,
  protection,
  pullRequestId,
  pullRequestUrl,
  repository,
  requiredChecksRule,
  thread,
} from '../../../../tests/pullRequestResponse.ts';
import { GhCommandError } from './process.ts';
import {
  readPullRequest,
  readWatchedPullRequest,
  readWatchedPullRequestSync,
} from './pullRequest.ts';
import { GhResponseError } from './response.ts';

describe('readPullRequest', () => {
  it.effect('asks gh for one pull request of the current repository', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* readPullRequest(30).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makePullRequestResponse();
        }),
      );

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
    }),
  );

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

  test.each([
    {
      name: 'no pull request',
      output: JSON.stringify({ data: { repository: { pullRequest: null } } }),
      message: 'gh returned an unexpected response at data.repository.pullRequest: Expected object',
    },
  ])('refuses $name', ({ output, message }) => {
    expect(() => parseFacts(output)).toThrow(new GhResponseError({ message }));
  });

  test.each([
    {
      name: 'a head that is not a string',
      changes: { headRefOid: 42 },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.headRefOid: Expected string',
    },
    {
      name: 'a draft flag that is not a boolean',
      changes: { isDraft: 'no' },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.isDraft: Expected boolean',
    },
    {
      name: 'a merge state that is not a string',
      changes: { mergeStateStatus: null },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.mergeStateStatus: Expected string',
    },
    {
      name: 'a missing mergeable value',
      changes: { mergeable: undefined },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.mergeable: Missing key',
    },
    {
      name: 'a list of files that is not an object',
      changes: { files: 'src/cli.ts' },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.files: Expected object | null',
    },
    {
      name: 'a file without a path',
      changes: { files: { nodes: [{}] } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.files.nodes[0].path: Missing key',
    },
    {
      name: 'an ID that is not a string',
      changes: { id: 30 },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.id: Expected string',
    },
    {
      name: 'an address that is not a string',
      changes: { url: null },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.url: Expected string',
    },
    {
      name: 'a state that is not a string',
      changes: { state: null },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.state: Expected string',
    },
    {
      name: 'a state it does not know',
      changes: { state: 'LOCKED' },
      message: "gh returned an unknown pull request state: 'LOCKED'",
    },
    {
      name: 'a thread without its resolved flag',
      changes: { reviewThreads: connection([{ comments: { nodes: [] } }]) },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].isResolved: Missing key',
    },
    {
      name: 'more threads than one page holds',
      changes: { reviewThreads: connection([thread(true)], true) },
      message:
        "gh returned more than 100 entries in 'reviewThreads', and fyr reads only the first 100",
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new GhResponseError({ message }));
  });

  test('refuses a response that does not name the signed-in user', () => {
    const output = makePullRequestResponse().replace('"viewer":{"login":"sQVe"}', '"viewer":null');

    expect(() => parseFacts(output)).toThrow(
      new GhResponseError({
        message: 'gh returned an unexpected response at data.viewer: Expected object',
      }),
    );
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
      message: 'gh returned an unexpected response: Expected object',
    },
    {
      name: 'no data',
      output: '{}',
      message: 'gh returned an unexpected response at data: Missing key',
    },
  ])('refuses $name', ({ output, message }) => {
    expect(() => parseFacts(output)).toThrow(new GhResponseError({ message }));
  });

  test.each([
    {
      name: 'threads without a page marker',
      changes: { reviewThreads: { nodes: [] } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.pageInfo: Missing key',
    },
    {
      name: 'a page marker that is not a boolean',
      changes: { reviewThreads: { pageInfo: { hasNextPage: 'no' }, nodes: [] } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.pageInfo.hasNextPage: Expected boolean',
    },
    {
      name: 'threads that are not a list',
      changes: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: {} } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes: Expected array',
    },
    {
      name: 'a thread that is not an object',
      changes: { reviewThreads: connection([thread(true), 'thread']) },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[1]: Expected object',
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new GhResponseError({ message }));
  });
});

const watchedPullRequestCall = [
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
];

describe('readWatchedPullRequest', () => {
  it.effect(
    'asks gh for a watcher for the pull request of the repository that the watcher names',
    () =>
      Effect.gen(function* () {
        const calls: string[][] = [];

        yield* readWatchedPullRequest(repository, 30).pipe(
          withGh((ghArguments) => {
            calls.push(ghArguments);

            return makePullRequestResponse();
          }),
        );

        expect(calls).toEqual([watchedPullRequestCall]);
      }),
  );

  it.effect('reads for a watcher what it reads otherwise', () =>
    Effect.gen(function* () {
      const output = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });
      const facts = yield* readPullRequest(30).pipe(withGh(() => output));
      const watched = yield* readWatchedPullRequest(repository, 30).pipe(withGh(() => output));

      expect(watched).toEqual(facts);
    }),
  );

  it.effect('fails with the message of gh when gh fails', () =>
    Effect.gen(function* () {
      const message = 'gh: Could not resolve to a PullRequest with the number of 9999.';

      const reading = readPullRequest(9999).pipe(
        withGh(() => {
          throw new GhCommandError({ message: message, exitStatus: 1 });
        }),
      );

      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(new GhCommandError({ message, exitStatus: 1 }));
    }),
  );

  it.effect('fails with the problem when the response is not a pull request', () =>
    Effect.gen(function* () {
      const reading = readPullRequest(30).pipe(withGh(() => '{}'));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(
        new GhResponseError({
          message: 'gh returned an unexpected response at data: Missing key',
        }),
      );
    }),
  );
});

describe('readWatchedPullRequestSync', () => {
  test('reads the pull request through runGh', () => {
    const calls: string[][] = [];

    const facts = readWatchedPullRequestSync(repository, 30, (ghArguments) => {
      calls.push(ghArguments);

      return makePullRequestResponse({ state: 'MERGED', baseRef: null });
    });

    expect({ calls, state: facts.state }).toEqual({
      calls: [watchedPullRequestCall],
      state: 'merged',
    });
  });
});
