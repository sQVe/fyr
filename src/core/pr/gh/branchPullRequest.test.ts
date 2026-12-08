import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import {
  connection,
  makeBranchResponse,
  repository,
} from '../../../../tests/pullRequestResponse.ts';
import {
  BranchPullRequestError,
  findBranchPullRequest,
  findBranchPullRequestOf,
  findBranchPullRequestOfSync,
} from './branchPullRequest.ts';
import { GhResponseError } from './response.ts';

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
