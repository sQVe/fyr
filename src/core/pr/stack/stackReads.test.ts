import { describe, expect, test } from 'vitest';

import {
  makeOpenPullRequestsResponse,
  makeSummaryResponse,
  pullRequestNode,
  rulesConnection,
} from '../../../../tests/stackResponse.ts';
import { readOpenPullRequests, readPullRequestSummary } from './stackReads.ts';

describe('readOpenPullRequests', () => {
  test('asks gh for the open pull requests of the current repository', () => {
    const calls: string[][] = [];

    readOpenPullRequests((ghArguments) => {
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
    const result = readOpenPullRequests(() => makeOpenPullRequestsResponse([pullRequestNode(7)]));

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
    const result = readOpenPullRequests(() =>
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

    const result = readOpenPullRequests(() =>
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
    const result = readOpenPullRequests(() => makeOpenPullRequestsResponse([], false, 'develop'));

    expect(result.defaultBranch).toBe('develop');
  });

  test('reads a deleted author as ghost', () => {
    const result = readOpenPullRequests(() =>
      makeOpenPullRequestsResponse([pullRequestNode(1, { author: null })]),
    );

    expect(result.openPullRequests[0]?.author).toBe('ghost');
  });

  test('refuses a second page of pull requests', () => {
    expect(() => readOpenPullRequests(() => makeOpenPullRequestsResponse([], true))).toThrow(
      "gh returned more than 100 entries in 'pullRequests', and fyr reads only the first 100",
    );
  });
});

describe('readPullRequestSummary', () => {
  test('asks gh for one pull request by number and reads its state', () => {
    const calls: string[][] = [];

    const summary = readPullRequestSummary(42, (ghArguments) => {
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
    const summary = readPullRequestSummary(42, () =>
      makeSummaryResponse(pullRequestNode(42, { state: 'CLOSED' })),
    );

    expect(summary.state).toBe('closed');
  });

  test('refuses a state it does not know', () => {
    expect(() =>
      readPullRequestSummary(42, () =>
        makeSummaryResponse(pullRequestNode(42, { state: 'DRAFT' })),
      ),
    ).toThrow("gh returned an unknown pull request state: 'DRAFT'");
  });
});
