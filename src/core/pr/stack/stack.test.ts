import { describe, expect, test } from 'vitest';

import type { PullRequestSummary } from '../gh/gh.ts';
import { describeStack, planStack } from './stack.ts';
import type { RepositoryState, StackInput } from './stack.ts';

const pullRequest = (
  number: number,
  baseRefName: string,
  headRefName: string,
  changes: Partial<PullRequestSummary> = {},
): PullRequestSummary => ({
  number,
  state: 'open',
  author: 'owner',
  baseRefName,
  headRefName,
  headRefOid: `oid${String(number)}`,
  isCrossRepository: false,
  isHeadProtected: false,
  ...changes,
});

const input = (
  changes: Partial<RepositoryState> & { given?: PullRequestSummary[] },
): StackInput => {
  const { given = [], ...repositoryChanges } = changes;

  return {
    given,
    repository: {
      openPullRequests: [],
      currentBranch: 'elsewhere',
      defaultBranch: 'main',
      ...repositoryChanges,
    },
  };
};

const numbersAndSources = (stackInput: StackInput): string[] =>
  planStack(stackInput).lines.map((line) => `${line.source} ${String(line.pullRequest.number)}`);

const threeLayers = [
  pullRequest(1, 'main', 'one'),
  pullRequest(2, 'one', 'two'),
  pullRequest(3, 'two', 'three'),
];

describe('planStack', () => {
  test('walks down and up from the current branch, bottom first', () => {
    const plan = input({ openPullRequests: threeLayers, currentBranch: 'two' });

    expect(numbersAndSources(plan)).toEqual(['stack 1', 'current 2', 'stack 3']);
  });

  test('prints given pull requests without walking their neighbours', () => {
    const plan = input({ openPullRequests: threeLayers, given: [threeLayers[1]!] });

    expect(numbersAndSources(plan)).toEqual(['given 2']);
  });

  test('keeps the source given for a given pull request that the walk also finds', () => {
    const plan = input({
      openPullRequests: threeLayers,
      given: [threeLayers[0]!],
      currentBranch: 'two',
    });

    expect(numbersAndSources(plan)).toEqual(['given 1', 'current 2', 'stack 3']);
  });

  test('prints a given pull request that is also the current one as current', () => {
    const plan = input({
      openPullRequests: threeLayers,
      given: [threeLayers[1]!],
      currentBranch: 'two',
    });

    expect(numbersAndSources(plan)).toEqual(['stack 1', 'current 2', 'stack 3']);
  });

  test('prints every child of a branching stack after its parent', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'one'),
      pullRequest(3, 'one', 'left'),
      pullRequest(2, 'one', 'right'),
      pullRequest(4, 'left', 'leaf'),
    ];

    const plan = input({ openPullRequests, currentBranch: 'one' });

    expect(numbersAndSources(plan)).toEqual(['current 1', 'stack 2', 'stack 3', 'stack 4']);
  });

  test('never walks up from a layer it found going down', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'develop'),
      pullRequest(2, 'develop', 'feature'),
      pullRequest(3, 'develop', 'other-feature'),
    ];

    const plan = input({ openPullRequests, currentBranch: 'feature' });

    expect(numbersAndSources(plan)).toEqual(['stack 1', 'current 2']);
  });

  test('walks neither way when the current branch is protected', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'develop', { isHeadProtected: true }),
      pullRequest(2, 'develop', 'feature'),
    ];

    const plan = input({ openPullRequests, currentBranch: 'develop' });

    expect(numbersAndSources(plan)).toEqual(['current 1']);
  });

  test('stops the walk down at a protected branch', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'develop', { isHeadProtected: true }),
      pullRequest(2, 'develop', 'feature'),
    ];

    const plan = input({ openPullRequests, currentBranch: 'feature' });

    expect(numbersAndSources(plan)).toEqual(['current 2']);
  });

  test('never takes a pull request from a default branch other than main as a layer', () => {
    const openPullRequests = [
      pullRequest(1, 'release', 'develop'),
      pullRequest(2, 'develop', 'feature'),
    ];

    const plan = input({ openPullRequests, currentBranch: 'feature', defaultBranch: 'develop' });

    expect(numbersAndSources(plan)).toEqual(['current 2']);
  });

  test('walks neither way when the current branch is the default branch', () => {
    const openPullRequests = [pullRequest(1, 'release', 'main'), pullRequest(2, 'main', 'feature')];

    const plan = input({ openPullRequests, currentBranch: 'main' });

    expect(numbersAndSources(plan)).toEqual(['current 1']);
  });

  test('keeps only layers by the author of the current pull request', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'one', { author: 'teammate' }),
      pullRequest(2, 'one', 'two'),
      pullRequest(3, 'two', 'three', { author: 'teammate' }),
    ];

    const plan = input({ openPullRequests, currentBranch: 'two' });

    expect(numbersAndSources(plan)).toEqual(['current 2']);
  });

  test('never walks through a pull request from another repository', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'one', { isCrossRepository: true }),
      pullRequest(2, 'one', 'two'),
      pullRequest(3, 'two', 'three', { isCrossRepository: true }),
    ];

    const plan = input({ openPullRequests, currentBranch: 'two' });

    expect(numbersAndSources(plan)).toEqual(['current 2']);
  });

  test('ignores a pull request from another repository that has the current branch as head', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'two', { isCrossRepository: true }),
      pullRequest(2, 'main', 'two'),
    ];

    const plan = input({ openPullRequests, currentBranch: 'two' });

    expect(planStack(plan)).toMatchObject({ problems: [] });
    expect(numbersAndSources(plan)).toEqual(['current 2']);
  });

  test('sorts given pull requests that form a stack by base and head, not by number', () => {
    const given = [pullRequest(89, 'upper-base', 'upper'), pullRequest(120, 'main', 'upper-base')];

    expect(numbersAndSources(input({ given }))).toEqual(['given 120', 'given 89']);
  });

  test('sorts unrelated pull requests by number', () => {
    const given = [pullRequest(90, 'main', 'b'), pullRequest(89, 'main', 'a')];

    expect(numbersAndSources(input({ given }))).toEqual(['given 89', 'given 90']);
  });

  test('reports two open pull requests that have the current branch as head', () => {
    const openPullRequests = [pullRequest(1, 'main', 'two'), pullRequest(2, 'one', 'two')];

    const plan = planStack(input({ openPullRequests, currentBranch: 'two' }));

    expect(plan.problems).toEqual([
      'the open pull requests #1 and #2 have the current branch two as head',
    ]);
  });

  test('reports two layers below with the same head and keeps what it found', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'one'),
      pullRequest(2, 'develop', 'one'),
      pullRequest(3, 'one', 'two'),
    ];

    const plan = planStack(input({ openPullRequests, currentBranch: 'two', given: [] }));

    expect(plan.problems).toEqual(['the open pull requests #1 and #2 have one as head']);
    expect(plan.lines.map((line) => line.pullRequest.number)).toEqual([3]);
  });

  test('reports a cycle and stops the walk', () => {
    const openPullRequests = [pullRequest(1, 'two', 'one'), pullRequest(2, 'one', 'two')];

    const plan = planStack(input({ openPullRequests, currentBranch: 'two' }));

    expect(plan.problems).toEqual(['the pull requests #1 and #2 form a cycle']);

    const numbers = plan.lines.map((line) => line.pullRequest.number);

    expect(numbers).toEqual([1, 2]);
  });

  test('names every pull request of a longer cycle', () => {
    const openPullRequests = [
      pullRequest(1, 'three', 'one'),
      pullRequest(2, 'one', 'two'),
      pullRequest(3, 'two', 'three'),
    ];

    const plan = planStack(input({ openPullRequests, currentBranch: 'three' }));

    expect(plan.problems).toEqual(['the pull requests #1, #2 and #3 form a cycle']);
  });

  test('names only the pull requests in the cycle, not the one that leads into it', () => {
    const openPullRequests = [
      pullRequest(1, 'two', 'one'),
      pullRequest(2, 'one', 'two'),
      pullRequest(3, 'one', 'three'),
    ];

    const plan = planStack(input({ openPullRequests, currentBranch: 'three' }));

    expect(plan.problems).toEqual(['the pull requests #1 and #2 form a cycle']);
  });

  test('walks up through a given pull request and keeps its source', () => {
    const plan = input({
      openPullRequests: threeLayers,
      currentBranch: 'one',
      given: [threeLayers[1]!],
    });

    expect(numbersAndSources(plan)).toEqual(['current 1', 'given 2', 'stack 3']);
  });

  test('reports two open pull requests with the same head on the walk up', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'anchor'),
      pullRequest(3, 'anchor', 'leaf'),
      pullRequest(4, 'middle', 'leaf'),
    ];

    const plan = planStack(input({ openPullRequests, currentBranch: 'anchor' }));

    expect(plan.problems).toEqual(['the open pull requests #3 and #4 have leaf as head']);
    expect(plan.lines.map((line) => line.pullRequest.number)).toEqual([1]);
  });

  test('prints given pull requests in a cycle by number', () => {
    const stackInput: StackInput = {
      given: [pullRequest(20, 'b', 'a'), pullRequest(30, 'a', 'b'), pullRequest(1, 'a', 'c')],
      repository: undefined,
    };

    expect(numbersAndSources(stackInput)).toEqual(['given 1', 'given 20', 'given 30']);
  });

  test('reports a same-head problem once when two paths reach it', () => {
    const openPullRequests = [
      pullRequest(1, 'main', 'anchor'),
      pullRequest(2, 'anchor', 'left'),
      pullRequest(3, 'anchor', 'right'),
      pullRequest(4, 'left', 'leaf'),
      pullRequest(5, 'right', 'leaf'),
    ];

    const plan = planStack(input({ openPullRequests, currentBranch: 'anchor' }));

    expect(plan.problems).toEqual(['the open pull requests #4 and #5 have leaf as head']);
    expect(plan.lines.map((line) => line.pullRequest.number)).toEqual([1, 2, 3]);
  });

  test('never sorts after a pull request from another repository as a parent', () => {
    const stackInput: StackInput = {
      given: [
        pullRequest(10, 'topic', 'mine'),
        pullRequest(20, 'main', 'topic', { isCrossRepository: true }),
      ],
      repository: undefined,
    };

    expect(numbersAndSources(stackInput)).toEqual(['given 10', 'given 20']);
  });
});

describe('describeStack', () => {
  test('prints one line per pull request, state first', () => {
    const plan = planStack(
      input({
        given: [pullRequest(7, 'main', 'gone', { state: 'merged' })],
        openPullRequests: threeLayers.slice(0, 2),
        currentBranch: 'two',
      }),
    );

    expect(describeStack(plan)).toBe(
      [
        'PR: open 1 stack base=main head=one oid=oid1',
        'PR: open 2 current base=one head=two oid=oid2',
        'PR: merged 7 given base=main head=gone oid=oid7',
        '',
      ].join('\n'),
    );
  });
});
