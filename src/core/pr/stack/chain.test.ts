import { describe, expect, test } from 'vitest';

import type { PullRequestSummary } from '../gh/gh.ts';
import { findLayers } from './chain.ts';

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

const bottom = pullRequest(1, 'main', 'a');

const chainOf = (bottomPullRequest: PullRequestSummary, openPullRequests: PullRequestSummary[]) =>
  findLayers(bottomPullRequest, { defaultBranch: 'main', openPullRequests });

const layerNumbers = (chain: ReturnType<typeof findLayers>) =>
  'problem' in chain ? chain : chain.layers.map((layer) => layer.number);

describe('findLayers', () => {
  test('lists the layers above the bottom, the lowest first', () => {
    const second = pullRequest(2, 'a', 'b');
    const third = pullRequest(3, 'b', 'c');

    expect(chainOf(bottom, [third, bottom, second])).toEqual({
      layers: [second, third],
      forkTop: undefined,
    });
  });

  test('lists no layer above a pull request with nothing on top', () => {
    expect(chainOf(bottom, [bottom])).toEqual({ layers: [], forkTop: undefined });
  });

  test('refuses a bottom that is not open', () => {
    const merged = pullRequest(1, 'main', 'a', { state: 'merged' });

    expect(chainOf(merged, [])).toEqual({ problem: '#1 is merged, not open' });
  });

  test('ends the chain at a pull request from another repository by the author', () => {
    const fork = pullRequest(3, 'b', 'a', { isCrossRepository: true });
    const layer = pullRequest(2, 'a', 'b');

    expect(chainOf(bottom, [bottom, layer, fork])).toEqual({ layers: [layer], forkTop: fork });
  });

  test('leaves out a pull request from another repository by another author', () => {
    const layer = pullRequest(2, 'a', 'b');
    const fork = pullRequest(3, 'b', 'c', { isCrossRepository: true, author: 'other' });

    expect(chainOf(bottom, [bottom, layer, fork])).toEqual({ layers: [layer], forkTop: undefined });
  });

  test('skips a pull request by another author', () => {
    const open = [bottom, pullRequest(2, 'a', 'b', { author: 'other' })];

    expect(layerNumbers(chainOf(bottom, open))).toEqual([]);
  });

  test.each([
    { name: 'the default branch', changes: { headRefName: 'main' } },
    { name: 'a locked branch', changes: { isHeadProtected: true } },
  ])('neither lists nor walks past a layer whose head is $name', ({ changes }) => {
    const shared = pullRequest(2, 'a', 'b', changes);
    const above = pullRequest(3, shared.headRefName, 'c');

    expect(layerNumbers(chainOf(bottom, [bottom, shared, above]))).toEqual([]);
  });

  test('lists no layer above a bottom from another repository', () => {
    const forkBottom = pullRequest(1, 'main', 'a', { isCrossRepository: true });

    expect(chainOf(forkBottom, [forkBottom, pullRequest(2, 'a', 'b')])).toEqual({
      layers: [],
      forkTop: undefined,
    });
  });

  test('refuses two pull requests on top of one branch', () => {
    const open = [bottom, pullRequest(4, 'a', 'd'), pullRequest(3, 'a', 'c')];

    expect(chainOf(bottom, open)).toEqual({
      problem: 'the pull requests #3 and #4 are both on top of the branch a',
    });
  });

  test('refuses a cycle back to the bottom', () => {
    const cycleBottom = pullRequest(1, 'b', 'a');

    expect(chainOf(cycleBottom, [cycleBottom, pullRequest(2, 'a', 'b')])).toEqual({
      problem: 'the pull requests above #1 form a cycle',
    });
  });

  test('refuses a cycle above the bottom when the open list leaves out the bottom', () => {
    const open = [pullRequest(2, 'a', 'b'), pullRequest(3, 'b', 'a')];

    expect(chainOf(bottom, open)).toEqual({
      problem: 'the pull requests above #1 form a cycle',
    });
  });

  test('refuses a layer whose head another open pull request has', () => {
    const open = [bottom, pullRequest(2, 'a', 'b'), pullRequest(4, 'main', 'b')];

    expect(chainOf(bottom, open)).toEqual({
      problem: 'the pull requests #2 and #4 have the same head branch b',
    });
  });

  test('ignores a pull request from another repository with the head of a layer', () => {
    const fork = pullRequest(4, 'main', 'b', { isCrossRepository: true });
    const second = pullRequest(2, 'a', 'b');

    expect(chainOf(bottom, [bottom, second, fork])).toEqual({
      layers: [second],
      forkTop: undefined,
    });
  });
});

const second = pullRequest(2, 'a', 'b');
const third = pullRequest(3, 'b', 'c');

const cutAt = (until: number, openPullRequests: PullRequestSummary[]) =>
  findLayers(bottom, { defaultBranch: 'main', openPullRequests }, until);

describe('findLayers until a layer', () => {
  test('cuts the chain after the named layer', () => {
    expect(cutAt(2, [bottom, second, third])).toEqual({ layers: [second], forkTop: undefined });
  });

  test('refuses a named layer that the bottom is on top of', () => {
    const cycleBottom = pullRequest(1, 'b', 'a');
    const open = { defaultBranch: 'main', openPullRequests: [cycleBottom, second] };

    expect(findLayers(cycleBottom, open, 2)).toEqual({
      problem: 'the pull requests above #1 form a cycle',
    });
  });

  test('keeps every layer up to a named layer with nothing on top', () => {
    expect(layerNumbers(cutAt(3, [bottom, second, third]))).toEqual([2, 3]);
  });

  test('reads no problem above the named layer', () => {
    const sibling = pullRequest(4, 'b', 'd');

    expect(layerNumbers(cutAt(2, [bottom, second, third, sibling]))).toEqual([2]);
  });

  test.each([
    { name: 'no pull request of the chain', until: 9 },
    { name: 'the bottom', until: 1 },
    { name: 'above a pull request from another repository', until: 4 },
  ])('refuses a number that is $name', ({ until }) => {
    const fork = pullRequest(3, 'b', 'c', { isCrossRepository: true });
    const above = pullRequest(4, 'c', 'd');

    expect(cutAt(until, [bottom, second, fork, above])).toEqual({
      problem: `#${String(until)} is no layer above #1`,
    });
  });

  test('keeps a pull request from another repository that is named', () => {
    const fork = pullRequest(3, 'b', 'c', { isCrossRepository: true });

    expect(cutAt(3, [bottom, second, fork])).toEqual({ layers: [second], forkTop: fork });
  });
});
