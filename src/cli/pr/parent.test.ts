import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import {
  refuseGh,
  runCliEffect,
  unusedPaths,
  usage,
  withCliServices,
} from '../../../tests/cliHarness.ts';
import type { CliResult } from '../../../tests/cliHarness.ts';
import { withGit } from '../../../tests/gitService.ts';
import {
  branchNode,
  fakeParentGh,
  fakeParentGit,
  makeBranchesResponse,
  stackNode,
} from '../../../tests/parentFakes.ts';
import type { RunGit } from '../../core/git.ts';
import { GhCommandError } from '../../core/pr/gh/gh.ts';
import type { RunGh } from '../../core/pr/gh/gh.ts';

const version = 'gh stack version 0.3.0\n';

const parent = (changes: Record<string, unknown> = {}) =>
  branchNode(77, { baseRefName: 'main', headRefName: 'feat/a', ...changes });

const answerBranches = (head: Record<string, unknown>[], base: Record<string, unknown>[]) =>
  fakeParentGh({ branches: makeBranchesResponse({ head, base }), version });

const run = (
  cliArguments: string[],
  runGh: RunGh,
  runGit: RunGit = fakeParentGit({}),
  ghRepository?: string,
) => {
  const command = runCliEffect(['pr', 'parent', ...cliArguments], unusedPaths, {
    runGh,
    ghRepository,
  }).pipe(withGit(runGit), withCliServices);

  return Effect.runSync(command);
};

const digestLinePattern = /^Digest: [0-9a-f]{64}$/mu;

// The digest is a hash, so a text test checks its form and reads it as `<sha256>`.
const maskDigest = (result: CliResult): CliResult => ({
  ...result,
  stdout: result.stdout.replace(digestLinePattern, 'Digest: <sha256>'),
});

const anyDigest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);

const unresolvedGh: RunGh = () => {
  throw new GhCommandError({ message: 'gh: Could not resolve to a Repository', exitStatus: 1 });
};

const detached: RunGit = (gitArguments) => (gitArguments[0] === 'branch' ? '\n' : 'false\n');

describe('fyr pr parent', () => {
  test('prints the parent and the link for a new pull request, and exits 0', () => {
    const result = run(['feat/a'], answerBranches([], [parent(stackNode(46, 3, 3))]));

    expect(maskDigest(result)).toEqual({
      exitCode: 0,
      stdout: [
        'PR: none',
        'Parent: 77 base=main stack=46 position=3 size=3 stack-base=main',
        'Link: gh stack link 46 <pr>',
        'Remote: origin owner=sQVe',
        'Digest: <sha256>',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('prints each problem and exits 1', () => {
    const head = [
      branchNode(78, { baseRefName: 'feat/a', autoMergeRequest: { enabledAt: 'now' } }),
    ];

    const result = run(['feat/a'], answerBranches(head, [parent(stackNode(46, 2, 3))]));

    expect(maskDigest(result)).toEqual({
      exitCode: 1,
      stdout: [
        'PR: 78 base=feat/a stack=none',
        'Parent: 77 base=main stack=46 position=2 size=3 stack-base=main',
        'Link: gh stack link 46 78',
        'Remote: origin owner=sQVe',
        'Digest: <sha256>',
        'Problem: the parent #77 is at position 2 of 3 in stack 46, not at the top',
        'Problem: #78 has auto-merge on, and gh stack link refuses it',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('prints no parent and no link for a base without an open pull request', () => {
    const result = run(['main'], answerBranches([], []));

    expect(maskDigest(result)).toEqual({
      exitCode: 0,
      stdout: 'PR: none\nParent: none\nLink: none\nRemote: origin owner=sQVe\nDigest: <sha256>\n',
      stderr: '',
    });
  });

  test('prints no owner when the push URL names no repository on GitHub, and exits 1', () => {
    const runGit = fakeParentGit({ config: { 'remote.origin.url': '/srv/git/fyr.git' } });
    const result = run(['main'], answerBranches([], []), runGit);

    expect(result.exitCode).toBe(1);

    expect(result.stdout).toContain('Remote: origin owner=none\nDigest: ');

    expect(result.stdout).toContain(
      "Problem: feat/b pushes to the remote 'origin', whose push URLs name no single repository " +
        'on github.com\n',
    );
  });

  test('prints no remote when the branch has none, and exits 1', () => {
    const result = run(['main'], answerBranches([], []), fakeParentGit({ hasOrigin: false }));

    expect(maskDigest(result)).toEqual({
      exitCode: 1,
      stdout: [
        'PR: none',
        'Parent: none',
        'Link: none',
        'Remote: none',
        'Digest: <sha256>',
        'Problem: feat/b has no push remote, since no setting names one, and the repository has ' +
          'no origin and not exactly one remote',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('prints a null remote with --json when the branch has none', () => {
    const result = run(
      ['main', '--json'],
      answerBranches([], []),
      fakeParentGit({ hasOrigin: false }),
    );

    expect(JSON.parse(result.stdout)).toMatchObject({ remote: null, remoteOwner: null });
  });

  test.each([[[]], [['--json']]])(
    'never prints a URL that a remote setting holds, with %j',
    (options) => {
      const url = 'https://x-access-token:secret@github.com/sQVe/fyr.git';
      const runGit = fakeParentGit({ config: { 'branch.feat/b.remote': url } });
      const result = run(['main', ...options], answerBranches([], []), runGit);

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain('feat/b pushes to the URL in branch.feat/b.remote');
      expect(result.stdout).not.toContain('secret');
    },
  );

  test('prints one JSON document with --json', () => {
    const head = [branchNode(78, { baseRefName: 'feat/a', ...stackNode(46, 3, 3) })];
    const result = run(['feat/a', '--json'], answerBranches(head, [parent(stackNode(46, 2, 3))]));

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');

    expect(JSON.parse(result.stdout)).toEqual({
      head: 'feat/b',
      base: 'feat/a',
      remote: 'origin',
      remoteOwner: 'sQVe',
      pullRequest: {
        number: 78,
        baseRefName: 'feat/a',
        stack: { number: 46, position: 3, size: 3, baseRefName: 'main' },
      },
      parent: {
        number: 77,
        baseRefName: 'main',
        stack: { number: 46, position: 2, size: 3, baseRefName: 'main' },
      },
      link: null,
      digest: anyDigest,
      problems: [],
    });
  });

  test('prints null for a missing pull request and parent with --json, and exits 1 on a problem', () => {
    const base = [parent(), branchNode(76, { headRefName: 'feat/a' })];
    const result = run(['--json', 'feat/a'], answerBranches([], base));

    expect(result.exitCode).toBe(1);

    expect(JSON.parse(result.stdout)).toEqual({
      head: 'feat/b',
      base: 'feat/a',
      remote: 'origin',
      remoteOwner: 'sQVe',
      pullRequest: null,
      parent: null,
      link: null,
      digest: anyDigest,
      problems: [
        'the open pull requests #76 and #77 both have feat/a as head, so the parent is unclear',
      ],
    });
  });

  test('exits 0 with --sha256 when the parent, the stacks and the remote are as approved', () => {
    const gh = answerBranches([], [parent(stackNode(46, 3, 3))]);
    const approved: unknown = JSON.parse(run(['feat/a', '--json'], gh).stdout);
    const digest = (approved as { digest: string }).digest;

    const result = run(['feat/a', '--sha256', digest], gh);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Digest: ${digest}\n`);
  });

  test('prints a problem and exits 1 with --sha256 when the parent base moved', () => {
    const approved: unknown = JSON.parse(
      run(['feat/a', '--json'], answerBranches([], [parent(stackNode(46, 3, 3))])).stdout,
    );

    const digest = (approved as { digest: string }).digest;
    const moved = answerBranches([], [parent({ baseRefName: 'feat/z', ...stackNode(46, 3, 3) })]);
    const result = run(['feat/a', '--sha256', digest], moved);

    expect(result.exitCode).toBe(1);

    expect(result.stdout).toContain(
      'Problem: the parent, a stack or the remote changed since the checked output; check again\n',
    );
  });

  test('reads the pull request of the branch --head names', () => {
    const calls: string[][] = [];

    const runGh = fakeParentGh(
      { branches: makeBranchesResponse({ base: [parent(stackNode(46, 1, 1))] }), version },
      calls,
    );

    const result = run(['feat/a', '--head', 'feat/c'], runGh);

    expect(result.exitCode).toBe(0);
    expect(calls[0]).toContain('head=feat/c');
  });

  test('exits 4 and prints nothing on stdout when stack work cannot run', () => {
    const runGh = fakeParentGh({
      branches: makeBranchesResponse({ base: [parent(stackNode(46, 1, 1))] }),
      version: new GhCommandError({ message: 'unknown command "stack" for "gh"', exitStatus: 1 }),
    });

    const result = run(['feat/a'], runGh);

    expect(result).toEqual({
      exitCode: 4,
      stdout: '',
      stderr:
        'fyr: pr parent cannot do stack work: gh-stack is not installed; run ' +
        '`gh extension install --force github/gh-stack`\n',
    });
  });

  test('prints a missing gh-stack as a problem and exits 1 when another problem stops too', () => {
    const runGh = fakeParentGh({
      branches: makeBranchesResponse({ base: [parent(stackNode(46, 2, 3))] }),
      version: new GhCommandError({ message: 'unknown command "stack" for "gh"', exitStatus: 1 }),
    });

    const result = run(['feat/a'], runGh);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');

    expect(result.stdout).toContain(
      'Problem: the parent #77 is at position 2 of 3 in stack 46, not at the top\n' +
        'Problem: gh-stack is not installed; run `gh extension install --force github/gh-stack`\n',
    );
  });

  test('exits 2 when a gh call fails', () => {
    expect(run(['feat/a'], unresolvedGh)).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr parent stopped: gh: Could not resolve to a Repository\n',
    });
  });

  test('exits 2 when no branch is checked out and --head is missing', () => {
    expect(run(['feat/a'], answerBranches([], []), detached)).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr parent needs --head when no branch is checked out\n',
    });
  });

  test.each([
    [['feat/b'], 'the current branch'],
    [['feat/a', '--head', 'feat/a'], '--head'],
  ])('exits 2 and reads nothing when the head from %j is the base, via %s', (parentArguments) => {
    const base = String(parentArguments[0]);

    expect(run(parentArguments, refuseGh)).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr parent needs a head other than the base ${base}\n`,
    });
  });

  test('exits 2 when GH_REPO names the repository, because it reads the local branches', () => {
    expect(run(['feat/a'], answerBranches([], []), fakeParentGit({}), 'sQVe/fyr')).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr parent reads the local repository, so it cannot run when GH_REPO is set\n',
    });
  });

  test('runs when GH_REPO is set but empty', () => {
    expect(run(['main'], answerBranches([], []), fakeParentGit({}), '').exitCode).toBe(0);
  });

  test.each([
    [[], 'pr parent needs a base branch'],
    [['feat/a', 'feat/c'], "unexpected argument 'feat/c' for pr parent"],
    [['feat/a', '--head'], 'pr parent --head needs a branch'],
    [['feat/a', '--head', '--json'], 'pr parent --head needs a branch'],
    [['feat/a', '--head', '-x'], 'pr parent --head needs a branch'],
    [['feat/a', '--head', 'x', '--head', 'y'], '--head was given twice'],
    [['--draft'], "unknown option '--draft' for pr parent"],
    [['feat/a', '--json', '--json'], '--json was given twice'],
    [[''], 'pr parent needs a base branch, not an empty name'],
    [['feat/a', '--head', ''], 'pr parent --head needs a branch, not an empty name'],
    [['feat/a', '--sha256'], 'pr parent --sha256 needs the digest of the checked output'],
    [['feat/a', '--sha256', '--json'], 'pr parent --sha256 needs the digest of the checked output'],
    [['feat/a', '--sha256', '-x'], 'pr parent --sha256 needs the digest of the checked output'],
    [['feat/a', '--sha256', 'ABC'], "'ABC' is not a SHA-256 digest of 64 lowercase hex digits"],
    [
      ['feat/a', '--sha256', 'a'.repeat(64), '--sha256', 'a'.repeat(64)],
      '--sha256 was given twice',
    ],
  ])('rejects %j with usage', (parentArguments, problem) => {
    expect(run(parentArguments, answerBranches([], []))).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: ${problem}\n${usage}`,
    });
  });
});
