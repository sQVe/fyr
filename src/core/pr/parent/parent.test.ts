import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { withGit } from '../../../../tests/gitService.ts';
import {
  branchNode,
  fakeParentGh,
  fakeParentGit,
  makeBranchesResponse,
  stackNode,
} from '../../../../tests/parentFakes.ts';
import { makeHeadsAnswer } from '../../../../tests/pullRequestResponse.ts';
import type { RunGit } from '../../git.ts';
import { GhCommandError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { checkParent, compareWithApproved } from './parent.ts';
import type { ParentResult } from './parent.ts';

interface Case {
  head?: Record<string, unknown>[];
  base?: Record<string, unknown>[];
  heads?: Record<string, unknown>[];
  baseBranch?: string;
  branches?: string[];
  config?: Record<string, string>;
  hasOrigin?: boolean;
}

const version = 'gh stack version 0.3.0\n';

const pullRequest = (number: number, changes: Record<string, unknown> = {}) =>
  branchNode(number, { baseRefName: 'feat/a', headRefName: 'feat/b', ...changes });

const parent = (changes: Record<string, unknown> = {}) =>
  branchNode(77, { baseRefName: 'main', headRefName: 'feat/a', ...changes });

const topOfStack = stackNode(46, 3, 3);

const anyDigest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);

const runCheckParent = (head: string, base: string, runGh: RunGh, runGit: RunGit): ParentResult => {
  const checking = checkParent(head, base).pipe(withGh(runGh), withGit(runGit));

  return Effect.runSync(checking);
};

const check = (testCase: Case, ghCalls: string[][] = [], gitCalls: string[][] = []) => {
  const runGh = fakeParentGh(
    {
      branches: makeBranchesResponse({ head: testCase.head ?? [], base: testCase.base ?? [] }),
      heads: makeHeadsAnswer(testCase.heads ?? []),
      version,
    },
    ghCalls,
  );

  const runGit = fakeParentGit(
    {
      branches: testCase.branches ?? [],
      config: testCase.config ?? {},
      hasOrigin: testCase.hasOrigin ?? true,
    },
    gitCalls,
  );

  return runCheckParent('feat/b', testCase.baseBranch ?? 'feat/a', runGh, runGit);
};

const readReport = (result: ParentResult) => {
  if (result.outcome !== 'checked') {
    throw new Error(`expected a report, got: ${result.problem}`);
  }

  return result.report;
};

describe('checkParent without a parent', () => {
  test('finds no parent for the default branch, and needs no gh-stack', () => {
    const ghCalls: string[][] = [];

    const result = check(
      { base: [branchNode(5, { headRefName: 'main' })], baseBranch: 'main' },
      ghCalls,
    );

    expect(readReport(result)).toEqual({
      head: 'feat/b',
      base: 'main',
      remote: 'origin',
      remoteOwner: 'sQVe',
      pullRequest: undefined,
      parent: undefined,
      link: undefined,
      digest: anyDigest,
      problems: [],
    });

    expect(ghCalls).toHaveLength(1);
  });

  test('reports the remote that git push picks for the branch, so the push can name it', () => {
    const result = check({
      baseBranch: 'main',
      config: {
        'branch.feat/b.pushRemote': 'mine',
        'remote.mine.url': 'git@github.com:sQVe/fyr.git',
      },
    });

    expect(readReport(result).remote).toBe('mine');
  });

  test('reports the owner of the repository that the remote pushes to', () => {
    const result = check({
      baseBranch: 'main',
      config: { 'remote.origin.url': 'https://github.com/Me/fyr.git' },
    });

    expect(readReport(result)).toMatchObject({ remoteOwner: 'Me', problems: [] });
  });

  test('reports no owner and a problem when the push URLs name no single repository on the host', () => {
    const result = check({
      baseBranch: 'main',
      config: { 'remote.origin.url': 'git@github.com:sQVe/fyr.git\ngit@gitlab.com:sQVe/fyr.git' },
    });

    expect(readReport(result)).toMatchObject({
      remoteOwner: undefined,
      problems: [
        "feat/b pushes to the remote 'origin', whose push URLs name no single repository on " +
          'github.com',
      ],
    });
  });

  test('reports no remote and a problem when the branch has no push remote', () => {
    const result = check({ baseBranch: 'main', hasOrigin: false });

    expect(readReport(result)).toMatchObject({
      remote: undefined,
      problems: [
        'feat/b has no push remote, since no setting names one, and the repository has no ' +
          'origin and not exactly one remote',
      ],
    });
  });

  test('finds no parent when no open pull request has the base as head', () => {
    const result = check({ head: [pullRequest(78)] });

    expect(readReport(result)).toMatchObject({
      pullRequest: { number: 78, baseRefName: 'feat/a', stack: undefined },
      parent: undefined,
      link: undefined,
      problems: [],
    });
  });

  test('stops when two open pull requests have the base as head', () => {
    const result = check({ base: [parent(), branchNode(76, { headRefName: 'feat/a' })] });

    expect(readReport(result)).toMatchObject({
      parent: undefined,
      link: undefined,
      problems: [
        'the open pull requests #76 and #77 both have feat/a as head, so the parent is unclear',
      ],
    });
  });

  test('finds the open pull request from the fork the branch pushes to, and leaves it plain', () => {
    const result = check({
      head: [
        pullRequest(78, { isCrossRepository: true, headRepository: { nameWithOwner: 'Me/fyr' } }),
      ],
      baseBranch: 'feat/a',
      config: { 'remote.origin.url': 'https://github.com/me/fyr.git' },
    });

    expect(readReport(result)).toMatchObject({
      pullRequest: { number: 78 },
      link: undefined,
      problems: [],
    });
  });

  test('leaves out a pull request from a fork of the same name on another host', () => {
    const result = check({
      head: [
        pullRequest(78, { isCrossRepository: true, headRepository: { nameWithOwner: 'me/fyr' } }),
      ],
      config: { 'remote.origin.url': 'https://gitlab.com/me/fyr.git' },
    });

    expect(readReport(result).pullRequest).toBeUndefined();
  });

  test('leaves out a pull request from a fork the branch does not push to', () => {
    const result = check({
      head: [
        pullRequest(78, {
          isCrossRepository: true,
          headRepository: { nameWithOwner: 'other/fyr' },
        }),
        pullRequest(79, { isCrossRepository: true, headRepository: null }),
      ],
      config: { 'remote.origin.url': 'https://github.com/me/fyr.git' },
    });

    expect(readReport(result).pullRequest).toBeUndefined();
  });

  test('stops when two open pull requests have this branch as head', () => {
    const result = check({ head: [pullRequest(79), pullRequest(78)], base: [parent(topOfStack)] });

    expect(readReport(result)).toMatchObject({
      pullRequest: undefined,
      link: undefined,
      problems: [
        'the open pull requests #78 and #79 both have feat/b as head, so this pull request is unclear',
      ],
    });
  });

  test('lets a pull request at the bottom of a stack keep its base without a parent', () => {
    const result = check({
      head: [pullRequest(78, { baseRefName: 'main', ...stackNode(46, 1, 2) })],
      baseBranch: 'main',
    });

    expect(readReport(result)).toMatchObject({ link: undefined, problems: [] });
  });

  test('stops when a pull request in a stack would get a new base, also without a parent', () => {
    const result = check({
      head: [pullRequest(78, { baseRefName: 'feat/a', ...stackNode(46, 1, 2) })],
      baseBranch: 'main',
    });

    expect(readReport(result).problems).toEqual([
      '#78 is in stack 46, and its base would change from feat/a to main; change a stacked base ' +
        'with gh stack',
    ]);
  });
});

describe('checkParent with a parent', () => {
  test('reports a missing gh-stack, so the caller can stop with the install step', () => {
    const runGh = fakeParentGh({
      branches: makeBranchesResponse({ base: [parent(topOfStack)] }),
      version: new GhCommandError({ message: 'unknown command "stack" for "gh"', exitStatus: 1 }),
    });

    const result = runCheckParent('feat/b', 'feat/a', runGh, fakeParentGit({}));

    expect(result).toEqual({
      outcome: 'noStackTools',
      problem: 'gh-stack is not installed; run `gh extension install --force github/gh-stack`',
    });
  });

  test.each<[string, Case, string]>([
    [
      'the parent is not at the top',
      { base: [parent(stackNode(46, 2, 3))] },
      'the parent #77 is at position 2 of 3 in stack 46, not at the top',
    ],
    [
      'the branch has no push remote',
      { base: [parent(topOfStack)], hasOrigin: false },
      'feat/b has no push remote, since no setting names one, and the repository has no origin ' +
        'and not exactly one remote',
    ],
  ])('reports a missing gh-stack among the problems when %s', (_name, testCase, problem) => {
    const runGh = fakeParentGh({
      branches: makeBranchesResponse({ base: testCase.base ?? [] }),
      version: new GhCommandError({ message: 'unknown command "stack" for "gh"', exitStatus: 1 }),
    });

    const runGit = fakeParentGit({ hasOrigin: testCase.hasOrigin ?? true });
    const result = runCheckParent('feat/b', 'feat/a', runGh, runGit);

    expect(readReport(result).problems).toEqual([
      problem,
      'gh-stack is not installed; run `gh extension install --force github/gh-stack`',
    ]);
  });

  test.each<[string, Case, string]>([
    [
      'the parent is not at the top',
      { base: [parent(stackNode(46, 2, 3))] },
      'the parent #77 is at position 2 of 3 in stack 46, not at the top',
    ],
    [
      'the branch pushes to a fork',
      {
        base: [parent(topOfStack)],
        config: { 'remote.origin.url': 'git@github.com:someone/fyr.git' },
      },
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; GitHub stacks only " +
        'branches of the same repository',
    ],
  ])('reports that %s also when the pull request is in another stack', (_name, testCase, stop) => {
    const result = check({ head: [pullRequest(78, stackNode(50, 1, 2))], ...testCase });

    expect(readReport(result).problems).toEqual([
      '#78 is in stack 50, not in the stack of the parent #77',
      stop,
    ]);
  });

  test('links a new pull request on top of the parent stack by the stack number', () => {
    const result = check({ base: [parent(topOfStack)] });

    expect(readReport(result)).toEqual({
      head: 'feat/b',
      base: 'feat/a',
      remote: 'origin',
      remoteOwner: 'sQVe',
      pullRequest: undefined,
      parent: {
        number: 77,
        baseRefName: 'main',
        headRepository: 'sQVe/fyr',
        stack: { number: 46, position: 3, size: 3, baseRefName: 'main' },
        hasAutoMerge: false,
        isInMergeQueue: false,
      },
      link: 'gh stack link 46 <pr>',
      digest: anyDigest,
      problems: [],
    });
  });

  test('links an open pull request by its number', () => {
    const result = check({ head: [pullRequest(78)], base: [parent(topOfStack)] });

    expect(readReport(result).link).toBe('gh stack link 46 78');
  });

  test('links to a parent in no stack with the parent base, quoted for the shell', () => {
    const result = check({ base: [parent({ baseRefName: "it's$base" })] });

    expect(readReport(result)).toMatchObject({
      link: `gh stack link --base 'it'\\''s$base' 77 <pr>`,
      problems: [],
    });
  });

  test('needs no link for a pull request already in the parent stack, and runs no link check', () => {
    const gitCalls: string[][] = [];

    const result = check(
      {
        head: [pullRequest(78, { autoMergeRequest: { enabledAt: 'now' }, ...stackNode(46, 3, 3) })],
        base: [parent(stackNode(46, 2, 3))],
        branches: ['46'],
      },
      [],
      gitCalls,
    );

    expect(readReport(result)).toMatchObject({ link: undefined, problems: [] });
    expect(gitCalls.map(([command]) => command)).not.toContain('for-each-ref');
  });

  test('stops when the pull request is in another stack than the parent', () => {
    const result = check({
      head: [pullRequest(78, stackNode(50, 1, 2))],
      base: [parent(topOfStack)],
    });

    expect(readReport(result)).toMatchObject({
      link: undefined,
      problems: ['#78 is in stack 50, not in the stack of the parent #77'],
    });
  });

  test('reports both a base change and another stack than the parent', () => {
    const result = check({
      head: [pullRequest(78, { baseRefName: 'feat/x', ...stackNode(50, 2, 2) })],
      base: [parent(topOfStack)],
    });

    expect(readReport(result).problems).toEqual([
      '#78 is in stack 50, and its base would change from feat/x to feat/a; change a stacked base ' +
        'with gh stack',
      '#78 is in stack 50, not in the stack of the parent #77',
    ]);
  });

  test('reports a base change of a stacked pull request also when the parent is unclear', () => {
    const result = check({
      head: [pullRequest(78, { baseRefName: 'feat/x', ...stackNode(50, 2, 2) })],
      base: [parent(), branchNode(76, { headRefName: 'feat/a' })],
    });

    expect(readReport(result).problems).toEqual([
      'the open pull requests #76 and #77 both have feat/a as head, so the parent is unclear',
      '#78 is in stack 50, and its base would change from feat/x to feat/a; change a stacked base ' +
        'with gh stack',
    ]);
  });

  test('stops when the pull request is in a stack and the parent is in none', () => {
    const result = check({ head: [pullRequest(78, stackNode(50, 1, 2))], base: [parent()] });

    expect(readReport(result).problems).toEqual([
      '#78 is in stack 50, not in the stack of the parent #77',
    ]);
  });

  test('stops when the parent is not at the top of its stack', () => {
    const result = check({ base: [parent(stackNode(46, 2, 3))] });

    expect(readReport(result)).toMatchObject({
      link: 'gh stack link 46 <pr>',
      problems: ['the parent #77 is at position 2 of 3 in stack 46, not at the top'],
    });
  });

  test('stops on local branches named only with digits', () => {
    const result = check({ base: [parent(topOfStack)], branches: ['main', '46', '12'] });

    expect(readReport(result).problems).toEqual([
      'local branches named only with digits: 46, 12; gh stack link pushes a branch that an ' +
        'argument names',
    ]);
  });

  test('stops when the pull request has auto-merge on or is in a merge queue', () => {
    const result = check({
      head: [
        pullRequest(78, { autoMergeRequest: { enabledAt: 'now' }, mergeQueueEntry: { id: 'q' } }),
      ],
      base: [parent(topOfStack)],
    });

    expect(readReport(result).problems).toEqual([
      '#78 has auto-merge on, and gh stack link refuses it',
      '#78 is in a merge queue, and gh stack link refuses it',
    ]);
  });

  test('stops when a parent in no stack has auto-merge on or is in a merge queue', () => {
    const result = check({
      base: [parent({ autoMergeRequest: { enabledAt: 'now' }, mergeQueueEntry: { id: 'q' } })],
    });

    expect(readReport(result).problems).toEqual([
      'the parent #77 has auto-merge on, and gh stack link refuses it',
      'the parent #77 is in a merge queue, and gh stack link refuses it',
    ]);
  });

  test('lets a parent in a stack have auto-merge on, because the link only adds on top', () => {
    const result = check({
      base: [parent({ autoMergeRequest: { enabledAt: 'now' }, ...topOfStack })],
    });

    expect(readReport(result).problems).toEqual([]);
  });

  test('stops when a parent in no stack has another open pull request head as base', () => {
    const ghCalls: string[][] = [];

    const result = check(
      { base: [parent({ baseRefName: 'feat/z' })], heads: [branchNode(76)] },
      ghCalls,
    );

    expect(readReport(result).problems).toEqual([
      'the parent #77 is in no stack, but its base feat/z is the head of #76; link #77 into a ' +
        'stack first',
    ]);

    expect(ghCalls.flat()).toContain('branch=feat/z');
  });

  test('reads no pull requests below a parent in no stack whose base is the default branch', () => {
    const ghCalls: string[][] = [];

    const result = check({ base: [parent()], heads: [branchNode(5)] }, ghCalls);

    expect(readReport(result).problems).toEqual([]);
    expect(ghCalls.filter((call) => call.includes('branch=main'))).toEqual([]);
  });

  test('stops when the branch pushes to a fork', () => {
    const result = check({
      head: [pullRequest(78)],
      base: [parent(topOfStack)],
      config: { 'remote.origin.url': 'git@github.com:someone/fyr.git' },
    });

    expect(readReport(result).problems).toEqual([
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; " +
        'GitHub stacks only branches of the same repository',
    ]);
  });
});

describe('the digest of a report', () => {
  const approved = readReport(check({ base: [parent(topOfStack)] }));

  test('stays the same when only the pull request this step created is new', () => {
    const later = readReport(check({ head: [pullRequest(78)], base: [parent(topOfStack)] }));

    expect(later.digest).toBe(approved.digest);
    expect(compareWithApproved(later, approved.digest).problems).toEqual([]);
  });

  test.each<[string, Case]>([
    ['the parent closed', {}],
    ['another parent', { base: [branchNode(76, { headRefName: 'feat/a', ...topOfStack })] }],
    ['a new parent base', { base: [parent({ baseRefName: 'feat/z', ...topOfStack })] }],
    ['a new parent place', { base: [parent(stackNode(46, 3, 4))] }],
    ['a stack for the pull request', { head: [pullRequest(78, topOfStack)], base: [parent()] }],
    [
      'another remote',
      {
        base: [parent(topOfStack)],
        config: {
          'branch.feat/b.pushRemote': 'mine',
          'remote.mine.url': 'git@github.com:sQVe/fyr.git',
        },
      },
    ],
    [
      'another push URL of the remote',
      {
        base: [parent(topOfStack)],
        config: { 'remote.origin.url': 'https://github.com/sQVe/fyr' },
      },
    ],
  ])('changes with %s, and the compare reports it', (_name, testCase) => {
    const later = readReport(check(testCase));
    const compared = compareWithApproved(later, approved.digest);

    expect(later.digest).not.toBe(approved.digest);

    expect(compared.problems).toEqual([
      ...later.problems,
      'the parent, a stack or the remote changed since the checked output; check again',
    ]);
  });
});
