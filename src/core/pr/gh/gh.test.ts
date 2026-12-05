import { describe, expect, test } from 'vitest';

import {
  connection,
  makeBranchResponse,
  makePullRequestResponse,
  pullRequestUrl,
  repository,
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

  test('passes on the error when gh fails', () => {
    const failure = new Error('gh: Could not resolve to a PullRequest with the number of 9999.');

    expect(() =>
      readPullRequest(9999, () => {
        throw failure;
      }),
    ).toThrow(failure);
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
