import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { readBothWays, withGh } from '../../../../tests/ghService.ts';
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
  readPullRequest,
  readWatchedPullRequest,
  readWatchedPullRequestSync,
} from './gh.ts';

describe('readPullRequest', () => {
  test('asks gh for a watcher for the pull request of the repository that the watcher names', () => {
    const calls: string[][] = [];

    readWatchedPullRequestSync(repository, 30, (ghArguments) => {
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

  it.effect('reads for a watcher what it reads otherwise', () =>
    Effect.gen(function* () {
      const output = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });
      const facts = yield* readPullRequest(30).pipe(withGh(() => output));

      expect(readWatchedPullRequestSync(repository, 30, () => output)).toEqual(facts);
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

  test('asks gh for the open pull requests of the current branch in the repository that it is given', () => {
    const calls: string[][] = [];

    const number = findBranchPullRequestOfSync(repository, (ghArguments) => {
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

  test.each([
    { name: 'no open pull request', forkNumbers: [] },
    { name: 'only pull requests from forks', forkNumbers: [7, 9] },
  ])('refuses a branch with $name', ({ forkNumbers }) => {
    expect(() =>
      findBranchPullRequestOfSync(repository, () => makeBranchResponse([], forkNumbers)),
    ).toThrow(
      new BranchPullRequestError({
        message:
          'no open pull request from this repository has the current branch as its head; ' +
          'pass a pull request number',
      }),
    );
  });

  it.effect('fails for a branch with no open pull request of its own', () =>
    Effect.gen(function* () {
      const response = makeBranchResponse([], [7]);
      const reading = findBranchPullRequest.pipe(withGh(() => response));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(
        new BranchPullRequestError({
          message:
            'no open pull request from this repository has the current branch as its head; ' +
            'pass a pull request number',
        }),
      );
    }),
  );

  it.effect('fails for a branch that is the head of several open pull requests', () =>
    Effect.gen(function* () {
      const response = makeBranchResponse([12, 15], [7]);
      const reading = findBranchPullRequest.pipe(withGh(() => response));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(
        new BranchPullRequestError({
          message:
            'the open pull requests #12 and #15 both have the current branch as their head; ' +
            'pass a pull request number',
        }),
      );
    }),
  );

  test('refuses a branch that is the head of several open pull requests in the repository that it is given', () => {
    expect(() =>
      findBranchPullRequestOfSync(repository, () => makeBranchResponse([12, 15], [7])),
    ).toThrow(
      new BranchPullRequestError({
        message:
          'the open pull requests #12 and #15 both have the current branch as their head; ' +
          'pass a pull request number',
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
      name: 'a pull request without its fork flag',
      output: JSON.stringify({
        data: { repository: { pullRequests: connection([{ number: 31 }]) } },
      }),
      message:
        'gh returned an unexpected response at data.repository.pullRequests.nodes[0].isCrossRepository: Missing key',
    },
  ])('refuses $name', ({ output, message }) => {
    expect(() => findBranchPullRequestOfSync(repository, () => output)).toThrow(
      new GhResponseError({ message }),
    );
  });

  it.effect('fails with the problem when the response is not a list of pull requests', () =>
    Effect.gen(function* () {
      const reading = findBranchPullRequest.pipe(withGh(() => 'not json'));
      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(
        new GhResponseError({ message: 'gh returned output that is not JSON' }),
      );
    }),
  );
});

describe('listenForEvents', () => {
  test('asks gh to wait for the next event of the pull request, up to the timeout', () => {
    const calls: string[][] = [];

    const result = listenForEventsSync(pullRequestUrl, 60, (ghArguments) => {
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
    const result = listenForEventsSync(pullRequestUrl, 60, () => {
      throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
    });

    expect(result).toEqual({ outcome: 'timeout' });
  });

  test.each([
    {
      name: 'gh exits with another status',
      failure: new GhCommandError({ message: 'unknown command "event"', exitStatus: 1 }),
    },
    {
      name: 'a signal ends gh',
      failure: new GhCommandError({ message: 'gh exited with status null', exitStatus: null }),
    },
    { name: 'gh does not start', failure: new Error('gh could not start: spawnSync gh ENOENT') },
  ])('reports a failure with its message when $name', ({ failure }) => {
    const result = listenForEventsSync(pullRequestUrl, 60, () => {
      throw failure;
    });

    expect(result).toEqual({ outcome: 'failed', message: failure.message });
  });

  test('reports a failure that is not an error as text', () => {
    const result = listenForEventsSync(pullRequestUrl, 60, () => {
      // Throws the string `stopped`, so the failure is no `Error`.
      AbortSignal.abort('stopped').throwIfAborted();

      return '';
    });

    expect(result).toEqual({ outcome: 'failed', message: 'stopped' });
  });
});

describe('the watcher readers on the Gh service', () => {
  it.effect('read a watched pull request as the synchronous read does', () =>
    Effect.gen(function* () {
      const output = makePullRequestResponse({ state: 'MERGED', baseRef: null });

      const both = yield* readBothWays(
        readWatchedPullRequest(repository, 30),
        (runGh) => readWatchedPullRequestSync(repository, 30, runGh),
        () => () => output,
      );

      expect(both.effect).toEqual(both.sync);
    }),
  );

  it.effect(
    'find the pull request of the branch in a named repository as the synchronous read does',
    () =>
      Effect.gen(function* () {
        const both = yield* readBothWays(
          findBranchPullRequestOf(repository),
          (runGh) => findBranchPullRequestOfSync(repository, runGh),
          () => () => makeBranchResponse([31], [7]),
        );

        expect(both.effect).toEqual(both.sync);
      }),
  );

  it.effect('fail for a branch with several open pull requests in a named repository', () =>
    Effect.gen(function* () {
      const reading = findBranchPullRequestOf(repository).pipe(
        withGh(() => makeBranchResponse([12, 15])),
      );

      const failure = yield* Effect.flip(reading);

      expect(failure).toEqual(
        new BranchPullRequestError({
          message:
            'the open pull requests #12 and #15 both have the current branch as their head; ' +
            'pass a pull request number',
        }),
      );
    }),
  );

  it.effect('listen for an event as the synchronous listen does', () =>
    Effect.gen(function* () {
      const both = yield* readBothWays(
        listenForEvents(pullRequestUrl, 60),
        (runGh) => listenForEventsSync(pullRequestUrl, 60, runGh),
        () => () => '{"type":"com.github.pull_request.head.changed.v1"}\n',
      );

      expect(both.effect).toEqual(both.sync);
      expect(both.effect.value).toEqual({ outcome: 'event' });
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
  ])('report $name', ({ failure, result }) =>
    Effect.gen(function* () {
      const listened = yield* listenForEvents(pullRequestUrl, 60).pipe(
        withGh(() => {
          throw failure;
        }),
      );

      expect(listened).toEqual(result);
    }),
  );
});
