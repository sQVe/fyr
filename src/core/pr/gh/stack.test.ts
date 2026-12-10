import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import {
  makeOpenPullRequestsResponse,
  makeSummaryResponse,
  pullRequestNode,
  rulesConnection,
} from '../../../../tests/stackResponse.ts';
import type { RunGh } from './process.ts';
import { GhResponseError } from './response.ts';
import {
  readOpenPullRequests,
  readOpenPullRequestsSync,
  readPullRequestSummary,
  readPullRequestSummarySync,
} from './stack.ts';

describe('readOpenPullRequestsSync', () => {
  test('asks gh for the open pull requests of the current repository', () => {
    const calls: string[][] = [];

    readOpenPullRequestsSync((ghArguments) => {
      calls.push(ghArguments);

      return makeOpenPullRequestsResponse([]);
    });

    expect(calls[0]?.slice(0, 7)).toEqual([
      'api',
      'graphql',
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-f',
    ]);

    expect(calls[0]?.[7]).toContain('pullRequests(states: OPEN, first: 100)');
  });

  test('reads the default branch and each pull request', () => {
    const result = readOpenPullRequestsSync(() =>
      makeOpenPullRequestsResponse([pullRequestNode(7)]),
    );

    expect(result).toEqual({
      defaultBranch: 'main',
      openPullRequests: [
        {
          number: 7,
          state: 'open',
          author: 'owner',
          baseRefName: 'main',
          headRefName: 'branch-7',
          headRefOid: 'oid7',
          isCrossRepository: false,
          isHeadProtected: false,
        },
      ],
    });
  });

  test('counts a head branch with a protection rule or a ruleset as protected', () => {
    const result = readOpenPullRequestsSync(() =>
      makeOpenPullRequestsResponse([
        pullRequestNode(1, {
          headRef: { branchProtectionRule: { id: 'rule' }, rules: rulesConnection([]) },
        }),
        pullRequestNode(2, {
          headRef: { branchProtectionRule: null, rules: rulesConnection(['UPDATE']) },
        }),
        pullRequestNode(3, { headRef: null }),
      ]),
    );

    expect(result.openPullRequests.map((pullRequest) => pullRequest.isHeadProtected)).toEqual([
      true,
      true,
      false,
    ]);
  });

  test('counts only a ruleset that locks the head branch as protection', () => {
    const qualityRules = ['REQUIRED_LINEAR_HISTORY', 'REQUIRED_STATUS_CHECKS'];

    const result = readOpenPullRequestsSync(() =>
      makeOpenPullRequestsResponse(
        [qualityRules, [...qualityRules, 'DELETION'], ['NON_FAST_FORWARD']].map((types, index) =>
          pullRequestNode(index + 1, {
            headRef: { branchProtectionRule: null, rules: rulesConnection(types) },
          }),
        ),
      ),
    );

    expect(result.openPullRequests.map((pullRequest) => pullRequest.isHeadProtected)).toEqual([
      false,
      true,
      true,
    ]);
  });

  test('reads a default branch that is not main', () => {
    const result = readOpenPullRequestsSync(() =>
      makeOpenPullRequestsResponse([], false, 'develop'),
    );

    expect(result.defaultBranch).toBe('develop');
  });

  test('reads a deleted author as ghost', () => {
    const result = readOpenPullRequestsSync(() =>
      makeOpenPullRequestsResponse([pullRequestNode(1, { author: null })]),
    );

    expect(result.openPullRequests[0]?.author).toBe('ghost');
  });

  test('refuses a second page of pull requests', () => {
    expect(() => readOpenPullRequestsSync(() => makeOpenPullRequestsResponse([], true))).toThrow(
      "gh returned more than 100 entries in 'pullRequests', and fyr reads only the first 100",
    );
  });
});

describe('readPullRequestSummarySync', () => {
  test('asks gh for one pull request by number and reads its state', () => {
    const calls: string[][] = [];

    const summary = readPullRequestSummarySync(42, (ghArguments) => {
      calls.push(ghArguments);

      return makeSummaryResponse(pullRequestNode(42, { state: 'MERGED' }));
    });

    expect(calls[0]?.slice(0, 9)).toEqual([
      'api',
      'graphql',
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-F',
      'number=42',
      '-f',
    ]);

    expect(summary.state).toBe('merged');
  });

  test('reads a closed pull request as closed', () => {
    const summary = readPullRequestSummarySync(42, () =>
      makeSummaryResponse(pullRequestNode(42, { state: 'CLOSED' })),
    );

    expect(summary.state).toBe('closed');
  });

  test('refuses a state it does not know', () => {
    expect(() =>
      readPullRequestSummarySync(42, () =>
        makeSummaryResponse(pullRequestNode(42, { state: 'DRAFT' })),
      ),
    ).toThrow("gh returned an unknown pull request state: 'DRAFT'");
  });
});

describe('readOpenPullRequests', () => {
  it.effect('reads the open pull requests through the Gh service', () =>
    Effect.gen(function* () {
      const result = yield* readOpenPullRequests.pipe(
        withGh(() => makeOpenPullRequestsResponse([pullRequestNode(7)])),
      );

      expect(result.openPullRequests.map((pullRequest) => pullRequest.number)).toEqual([7]);
    }),
  );

  it.effect('fails on a second page of rules of a head branch', () =>
    Effect.gen(function* () {
      const rules = { pageInfo: { hasNextPage: true }, nodes: [] };
      const node = pullRequestNode(7, { headRef: { branchProtectionRule: null, rules } });

      const failure = yield* failureOf(
        readOpenPullRequests.pipe(withGh(() => makeOpenPullRequestsResponse([node]))),
      );

      expect(failure).toEqual(
        new GhResponseError({
          message: "gh returned more than 100 entries in 'rules', and fyr reads only the first 100",
        }),
      );
    }),
  );
});

describe('readPullRequestSummary', () => {
  it.effect.each([1.5, Number.MAX_SAFE_INTEGER + 1])(
    'fails on the pull request number %s, which is no safe integer',
    (number) =>
      Effect.gen(function* () {
        const response = makeSummaryResponse(pullRequestNode(number));
        const reading = readPullRequestSummary(42).pipe(withGh(() => response));
        const failure = yield* failureOf(reading);

        expect(failure).toEqual(
          new GhResponseError({
            message:
              'gh returned an unexpected response at data.repository.pullRequest.number: ' +
              'Expected an integer',
          }),
        );
      }),
  );
});

const askedQueries = (read: (runGh: RunGh) => unknown, response: string): string => {
  const calls: string[][] = [];

  read((ghArguments) => {
    calls.push(ghArguments);

    return response;
  });

  return calls.flat().join(' ');
};

describe('the queries for pull request summaries', () => {
  test('ask for each field that a summary is read from, for a list and for one number', () => {
    const open = askedQueries(readOpenPullRequestsSync, makeOpenPullRequestsResponse([]));

    const one = askedQueries(
      (runGh) => readPullRequestSummarySync(42, runGh),
      makeSummaryResponse(pullRequestNode(42)),
    );

    const fields = ['headRefOid', 'branchProtectionRule { id }', 'nodes { type }'];

    expect(fields.filter((field) => !open.includes(field))).toEqual([]);
    expect(fields.filter((field) => !one.includes(field))).toEqual([]);
    expect(one).toContain('query=query($owner: String!, $name: String!, $number: Int!)');
  });
});

const rules = rulesConnection([]);

const openResponseOf = (repository: unknown) => JSON.stringify({ data: { repository } });

describe('the shape of an answer for open pull requests', () => {
  it.effect.each([
    { path: 'data.repository', response: JSON.stringify({ data: {} }) },
    { path: 'data.repository.defaultBranchRef', response: openResponseOf({}) },
    {
      path: 'data.repository.defaultBranchRef.name',
      response: openResponseOf({ defaultBranchRef: {} }),
    },
    {
      path: 'data.repository.pullRequests.nodes[0].author.login',
      response: makeOpenPullRequestsResponse([pullRequestNode(1, { author: {} })]),
    },
    {
      path: 'data.repository.pullRequests.nodes[0].headRef.branchProtectionRule',
      response: makeOpenPullRequestsResponse([pullRequestNode(1, { headRef: {} })]),
    },
    {
      path: 'data.repository.pullRequests.nodes[0].headRef.branchProtectionRule.id',
      response: makeOpenPullRequestsResponse([
        pullRequestNode(1, { headRef: { branchProtectionRule: {}, rules } }),
      ]),
    },
    {
      path: 'data.repository.pullRequests.nodes[0].headRef.rules.nodes[0].type',
      response: makeOpenPullRequestsResponse([
        pullRequestNode(1, {
          headRef: { branchProtectionRule: null, rules: { ...rules, nodes: [{}] } },
        }),
      ]),
    },
  ])('fails on a missing key at $path', ({ path, response }) =>
    Effect.gen(function* () {
      const reading = readOpenPullRequests.pipe(withGh(() => response));
      const failure = yield* failureOf(reading);
      const message = `gh returned an unexpected response at ${path}: Missing key`;

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});
