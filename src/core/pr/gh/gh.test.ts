import { it } from '@effect/vitest';
import { Effect, Exit, Result } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import {
  connection,
  makeBranchResponse,
  makePullRequestResponse,
  pullRequestUrl,
  repository,
} from '../../../../tests/pullRequestResponse.ts';
import {
  BranchPullRequestError,
  findBranchPullRequest,
  findBranchPullRequestOf,
  findBranchPullRequestOfSync,
  GhCommandError,
  GhResponseError,
  listenForEvents,
  listenForEventsSync,
  readCurrentRepository,
  readPullRequest,
  readWatchedPullRequest,
  readWatchedPullRequestSync,
} from './gh.ts';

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

const namedBranchCall = [
  'api',
  'graphql',
  '-f',
  'owner=sQVe',
  '-f',
  'name=fyr',
  '-F',
  'branch={branch}',
  '-f',
  expect.stringMatching(/^query=query\(\$owner: String!, \$name: String!, \$branch: String!\)/u),
];

const listenCall = [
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
];

const eventOutput = '{"type":"com.github.pull_request.head.changed.v1"}\n';

const noOwnPullRequest = new BranchPullRequestError({
  message:
    'no open pull request from this repository has the current branch as its head; ' +
    'pass a pull request number',
});

const severalPullRequests = new BranchPullRequestError({
  message:
    'the open pull requests #12 and #15 both have the current branch as their head; ' +
    'pass a pull request number',
});

describe('readPullRequest', () => {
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

const makeCurrentRepositoryResponse = (defaultBranchRef: { name: string } | null): string =>
  JSON.stringify({ data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef } } });

describe('readCurrentRepository', () => {
  it.effect('asks gh for the name and the default branch of the repository it uses', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const current = yield* readCurrentRepository.pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeCurrentRepositoryResponse({ name: 'trunk' });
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
          '-f',
          expect.stringMatching(/nameWithOwner\s+defaultBranchRef \{ name \}/u),
        ],
      ]);

      expect(current).toEqual({ nameWithOwner: 'sQVe/fyr', defaultBranch: 'trunk' });
    }),
  );

  it.effect('reads a repository without commits as one without a default branch', () =>
    Effect.gen(function* () {
      const current = yield* readCurrentRepository.pipe(
        withGh(() => makeCurrentRepositoryResponse(null)),
      );

      expect(current).toEqual({ nameWithOwner: 'sQVe/fyr', defaultBranch: undefined });
    }),
  );

  it.effect('fails with the problem when the response holds no repository name', () =>
    Effect.gen(function* () {
      const reading = readCurrentRepository.pipe(
        withGh(() => JSON.stringify({ data: { repository: { defaultBranchRef: null } } })),
      );

      const failure = yield* Effect.flip(reading);

      expect(failure).toBeInstanceOf(GhResponseError);
      expect(failure.message).toMatch(/nameWithOwner/u);
    }),
  );
});

describe('findBranchPullRequest', () => {
  it.effect('asks gh for the open pull requests of the current branch', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      yield* findBranchPullRequest.pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeBranchResponse([31]);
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
    }),
  );

  it.effect(
    'asks gh for the open pull requests of the current branch in the repository that it is given',
    () =>
      Effect.gen(function* () {
        const calls: string[][] = [];

        const number = yield* findBranchPullRequestOf(repository).pipe(
          withGh((ghArguments) => {
            calls.push(ghArguments);

            return makeBranchResponse([31]);
          }),
        );

        expect({ calls, number }).toEqual({ calls: [namedBranchCall], number: 31 });
      }),
  );

  it.effect('returns the number of the only open pull request of the branch', () =>
    Effect.gen(function* () {
      const number = yield* findBranchPullRequest.pipe(withGh(() => makeBranchResponse([31])));

      expect(number).toBe(31);
    }),
  );

  it.effect('ignores pull requests that forks opened from a branch of the same name', () =>
    Effect.gen(function* () {
      const response = makeBranchResponse([31], [7, 9]);
      const number = yield* findBranchPullRequest.pipe(withGh(() => response));

      expect(number).toBe(31);
    }),
  );

  it.effect('ignores pull requests that forks opened in the repository that it is given', () =>
    Effect.gen(function* () {
      const response = makeBranchResponse([31], [7]);
      const number = yield* findBranchPullRequestOf(repository).pipe(withGh(() => response));

      expect(number).toBe(31);
    }),
  );

  it.effect.each([
    { name: 'no open pull request', forkNumbers: [] },
    { name: 'only pull requests from forks', forkNumbers: [7, 9] },
  ])('fails for a branch with $name', ({ forkNumbers }) =>
    Effect.gen(function* () {
      const response = makeBranchResponse([], forkNumbers);
      const reading = findBranchPullRequest.pipe(withGh(() => response));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(noOwnPullRequest);
    }),
  );

  it.effect('fails for a branch that is the head of several open pull requests', () =>
    Effect.gen(function* () {
      const response = makeBranchResponse([12, 15], [7]);
      const reading = findBranchPullRequest.pipe(withGh(() => response));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(severalPullRequests);
    }),
  );

  it.effect('fails for a branch with several open pull requests in a named repository', () =>
    Effect.gen(function* () {
      const reading = findBranchPullRequestOf(repository).pipe(
        withGh(() => makeBranchResponse([12, 15], [7])),
      );

      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(severalPullRequests);
    }),
  );

  it.effect.each([
    {
      name: 'output that is not JSON',
      output: 'not json',
      message: 'gh returned output that is not JSON',
    },
    {
      name: 'no repository',
      output: JSON.stringify({ data: {} }),
      message: 'gh returned an unexpected response at data.repository: Missing key',
    },
    {
      name: 'pull requests that are not a list',
      output: JSON.stringify({
        data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: null } } },
      }),
      message:
        'gh returned an unexpected response at data.repository.pullRequests.nodes: Expected array',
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
      message:
        'gh returned an unexpected response at data.repository.pullRequests.nodes[0].number: Expected number',
    },
    {
      name: 'a pull request number that is not a whole number',
      output: JSON.stringify({
        data: {
          repository: {
            pullRequests: connection([{ number: 31.5, isCrossRepository: false }]),
          },
        },
      }),
      message:
        'gh returned an unexpected response at data.repository.pullRequests.nodes[0].number: Expected an integer',
    },
    {
      name: 'a pull request without its fork flag',
      output: JSON.stringify({
        data: { repository: { pullRequests: connection([{ number: 31 }]) } },
      }),
      message:
        'gh returned an unexpected response at data.repository.pullRequests.nodes[0].isCrossRepository: Missing key',
    },
  ])('fails on $name', ({ output, message }) =>
    Effect.gen(function* () {
      const reading = findBranchPullRequest.pipe(withGh(() => output));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('findBranchPullRequestOfSync', () => {
  test('finds the pull request of the branch through runGh', () => {
    const calls: string[][] = [];

    const number = findBranchPullRequestOfSync(repository, (ghArguments) => {
      calls.push(ghArguments);

      return makeBranchResponse([31]);
    });

    expect({ calls, number }).toEqual({ calls: [namedBranchCall], number: 31 });
  });
});

describe('listenForEvents', () => {
  it.effect('asks gh to wait for the next event of the pull request, up to the timeout', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const result = yield* listenForEvents(pullRequestUrl, 60).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return eventOutput;
        }),
      );

      expect({ calls, result }).toEqual({ calls: [listenCall], result: { outcome: 'event' } });
    }),
  );

  it.effect.each([
    {
      name: 'a timeout when gh exits with status 8',
      failure: new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 }),
      result: { outcome: 'timeout' },
    },
    {
      name: 'a failure with its message when gh exits with another status',
      failure: new GhCommandError({ message: 'unknown command "event"', exitStatus: 1 }),
      result: { outcome: 'failed', message: 'unknown command "event"' },
    },
    {
      name: 'a failure with its message when gh did not run to the end',
      failure: new GhCommandError({ message: 'gh could not start', exitStatus: null }),
      result: { outcome: 'failed', message: 'gh could not start' },
    },
  ])('reports $name', ({ failure, result }) =>
    Effect.gen(function* () {
      const listened = yield* listenForEvents(pullRequestUrl, 60).pipe(
        withGh(() => {
          throw failure;
        }),
      );

      expect(listened).toEqual(result);
    }),
  );

  it.effect('dies on a throw that is no gh failure', () =>
    Effect.gen(function* () {
      const bug = new TypeError('cannot read properties of undefined');

      const listening = listenForEvents(pullRequestUrl, 60).pipe(
        withGh(() => {
          throw bug;
        }),
      );

      const exit = yield* Effect.exit(listening);

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }),
  );
});

describe('listenForEventsSync', () => {
  test('listens for an event through runGh', () => {
    const calls: string[][] = [];

    const result = listenForEventsSync(pullRequestUrl, 60, (ghArguments) => {
      calls.push(ghArguments);

      return eventOutput;
    });

    expect({ calls, result }).toEqual({ calls: [listenCall], result: { outcome: 'event' } });
  });
});
