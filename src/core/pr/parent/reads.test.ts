import { describe, expect, test } from 'vitest';

import {
  branchNode,
  makeBranchesResponse,
  makeHeadsResponse,
  stackNode,
} from '../../../../tests/parentFakes.ts';
import { readBranches, readOpenHeads } from './reads.ts';

const readSecondPage = () =>
  readBranches('feat/b', 'feat/a', () => makeBranchesResponse({ hasNextPage: true }));

const readSecondHeadPage = () =>
  readBranches('feat/b', 'feat/a', () => makeBranchesResponse({ hasNextHeadPage: true }));

describe('readBranches', () => {
  test('passes both branches as text fields, so a branch with a plus sign reaches GitHub whole', () => {
    const calls: string[][] = [];

    readBranches('feat/a+b', '@parent', (ghArguments) => {
      calls.push(ghArguments);

      return makeBranchesResponse({});
    });

    const [call = []] = calls;

    expect(call.slice(0, 11)).toEqual([
      'api',
      'graphql',
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-f',
      'head=feat/a+b',
      '-f',
      'base=@parent',
      '-f',
    ]);

    expect(call[11]).toContain('head: pullRequests(headRefName: $head, states: OPEN, first: 100)');
    expect(call[11]).toContain('base: pullRequests(headRefName: $base, states: OPEN, first: 100)');
  });

  test('reads the repository, the default branch and each pull request with its stack', () => {
    const result = readBranches('feat/b', 'feat/a', () =>
      makeBranchesResponse({
        head: [branchNode(78, { baseRefName: 'feat/a', headRefName: 'feat/b' })],
        base: [branchNode(77, { headRefName: 'feat/a', ...stackNode(46, 2, 3) })],
        defaultBranch: 'trunk',
      }),
    );

    expect(result).toEqual({
      repository: { host: 'github.com', owner: 'sQVe', name: 'fyr' },
      defaultBranch: 'trunk',
      pullRequests: [
        {
          number: 78,
          baseRefName: 'feat/a',
          headRepository: 'sQVe/fyr',
          stack: undefined,
          hasAutoMerge: false,
          isInMergeQueue: false,
        },
      ],
      parents: [
        {
          number: 77,
          baseRefName: 'main',
          headRepository: 'sQVe/fyr',
          stack: { number: 46, position: 2, size: 3, baseRefName: 'main' },
          hasAutoMerge: false,
          isInMergeQueue: false,
        },
      ],
    });
  });

  test('keeps pull requests from a fork on the head with their repository, but no fork parent', () => {
    const fork = { isCrossRepository: true, headRepository: { nameWithOwner: 'someone/fyr' } };

    const result = readBranches('feat/b', 'feat/a', () =>
      makeBranchesResponse({
        head: [branchNode(78, fork), branchNode(79, { headRepository: null })],
        base: [branchNode(5, fork), branchNode(6)],
      }),
    );

    expect(
      result.pullRequests.map(({ number, headRepository }) => ({ number, headRepository })),
    ).toEqual([
      { number: 78, headRepository: 'someone/fyr' },
      { number: 79, headRepository: undefined },
    ]);

    expect(result.parents.map((pullRequest) => pullRequest.number)).toEqual([6]);
  });

  test('reads auto-merge and a merge queue entry', () => {
    const result = readBranches('feat/b', 'feat/a', () =>
      makeBranchesResponse({
        head: [branchNode(78, { autoMergeRequest: { enabledAt: 'now' } })],
        base: [branchNode(77, { mergeQueueEntry: { id: 'entry' } })],
      }),
    );

    expect(result.pullRequests[0]?.hasAutoMerge).toBe(true);
    expect(result.pullRequests[0]?.isInMergeQueue).toBe(false);
    expect(result.parents[0]?.hasAutoMerge).toBe(false);
    expect(result.parents[0]?.isInMergeQueue).toBe(true);
  });

  test('reads no parent for the default branch, so many pull requests from main do not fail', () => {
    const result = readBranches('feat/b', 'main', () =>
      makeBranchesResponse({ base: [branchNode(5)], hasNextPage: true }),
    );

    expect(result.parents).toEqual([]);
  });

  test('refuses a second page of pull requests', () => {
    expect(readSecondPage).toThrow("gh returned more than 100 entries in 'base'");
  });

  test('refuses a second page of pull requests with the head as head', () => {
    expect(readSecondHeadPage).toThrow("gh returned more than 100 entries in 'head'");
  });
});

describe('readOpenHeads', () => {
  test('returns the open pull requests of this repository with the branch as head', () => {
    const calls: string[][] = [];

    const numbers = readOpenHeads('feat/a+b', (ghArguments) => {
      calls.push(ghArguments);

      return makeHeadsResponse([branchNode(3), branchNode(4, { isCrossRepository: true })]);
    });

    expect(numbers).toEqual([3]);
    expect(calls[0]?.slice(6, 8)).toEqual(['-f', 'branch=feat/a+b']);

    expect(calls[0]?.[9]).toContain('pullRequests(headRefName: $branch, states: OPEN, first: 100)');
  });
});
