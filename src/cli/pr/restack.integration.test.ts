import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { runCliEffect, unusedPaths, usage, withRefusingGit } from '../../../tests/cliHarness.ts';
import { withGit } from '../../../tests/gitService.ts';
import { runGitIn } from '../../../tests/rebaseRepository.ts';
import { makeStackRepository, stackPullRequests } from '../../../tests/stackRepository.ts';
import type { StackRepository } from '../../../tests/stackRepository.ts';
import {
  answerPullRequests,
  pullRequestNode,
  rulesConnection,
} from '../../../tests/stackResponse.ts';
import type { RunGit } from '../../core/git.ts';
import type { RunGh } from '../../core/pr/gh/gh.ts';

const restackWith = (
  repository: StackRepository,
  restackArguments: string[],
  runGh: RunGh,
  ghRepository?: string,
) => {
  const effects = { runGh, runGit: repository.runGit, ghRepository };

  return runCliEffect(['pr', 'restack', ...restackArguments], unusedPaths, effects).pipe(
    withGit(repository.runGit),
    Effect.provide(NodeFileSystem.layer),
  );
};

const restack = (
  repository: StackRepository,
  restackArguments: string[],
  nodes: Record<string, unknown>[],
  ghRepository?: string,
) => restackWith(repository, restackArguments, answerPullRequests(nodes), ghRepository);

describe('fyr pr restack', () => {
  it.effect('moves each layer above onto its parent and changes no remote ref', () =>
    Effect.gen(function* () {
      const repository = makeStackRepository();
      const nodes = stackPullRequests(repository);
      const oldB = repository.head('b');
      const oldC = repository.head('c');
      const newA = repository.commit('a', 'fix.txt', 'fix\n');
      const remoteRefs = repository.remoteRefs();

      repository.breakRemote();

      const result = yield* restack(repository, ['1'], nodes);

      const newB = repository.head('b');
      const newC = repository.head('c');

      expect(result).toEqual({
        exitCode: 0,
        stdout: `Layer: base-only 2 old=${oldB} new=${newB}\nLayer: base-only 3 old=${oldC} new=${newC}\n`,
        stderr: '',
      });

      expect(repository.head('b~1')).toBe(newA);
      expect(repository.head('c~1')).toBe(newB);
      expect(repository.remoteRefs()).toBe(remoteRefs);
    }),
  );

  it.effect('moves no layer above the one that --until names', () =>
    Effect.gen(function* () {
      const repository = makeStackRepository();
      const nodes = stackPullRequests(repository);
      const oldB = repository.head('b');
      const oldC = repository.head('c');
      const newA = repository.commit('a', 'fix.txt', 'fix\n');

      const result = yield* restack(repository, ['1', '--until', '2'], nodes);

      expect(result).toEqual({
        exitCode: 0,
        stdout: `Layer: base-only 2 old=${oldB} new=${repository.head('b')}\n`,
        stderr: '',
      });

      expect(repository.head('b~1')).toBe(newA);
      expect(repository.head('c')).toBe(oldC);
    }),
  );

  it.effect('prints every layer as current on a rerun and moves nothing', () =>
    Effect.gen(function* () {
      const repository = makeStackRepository();
      const nodes = stackPullRequests(repository);

      repository.commit('a', 'fix.txt', 'fix\n');

      const first = yield* restack(repository, ['1'], nodes);
      const heads = [repository.head('b'), repository.head('c')];

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual({
        exitCode: 0,
        // The console of a test keeps the lines of the first run.
        stdout: `${first.stdout}Layer: current 2\nLayer: current 3\n`,
        stderr: '',
      });

      expect([repository.head('b'), repository.head('c')]).toEqual(heads);
    }),
  );

  it.effect('moves only the own commits of a layer when its parent was rewritten', () =>
    Effect.gen(function* () {
      const repository = makeStackRepository();
      const nodes = stackPullRequests(repository);

      repository.write('a', 'a.txt', 'amended\n');
      repository.runIn('a', ['commit', '--quiet', '--all', '--amend', '--no-edit']);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^Layer: base-only 2 .*\nLayer: base-only 3 .*\n$/v);
      expect(repository.head('b~1')).toBe(repository.head('a'));
    }),
  );
});

// A new commit on `a` that adds the file of `b`, so the rebase of `b` conflicts.
const makeConflict = () => {
  const repository = makeStackRepository();
  const nodes = stackPullRequests(repository);

  repository.commit('a', 'b.txt', 'from a\n');

  return { repository, nodes };
};

const resolveConflict = (repository: StackRepository) => {
  repository.write('b', 'b.txt', 'resolved\n');
  repository.runIn('b', ['add', 'b.txt']);
};

describe('fyr pr restack on a conflict', () => {
  it.effect('stops at the layer that conflicts and leaves its rebase in progress', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldC = repository.head('c');
      const remoteRefs = repository.remoteRefs();

      repository.breakRemote();

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual({
        exitCode: 1,
        stdout: 'Layer: conflict 2 b.txt\n',
        stderr: '',
      });

      expect(repository.runIn('b', ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD\n');
      expect(repository.runIn('b', ['diff', '--name-only', '--diff-filter=U'])).toBe('b.txt\n');
      expect(repository.head('c')).toBe(oldC);
      expect(repository.remoteRefs()).toBe(remoteRefs);
    }),
  );

  it.effect('finishes a resolved layer as changed with --continue, then the layers above', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldB = repository.head('b');
      const oldC = repository.head('c');

      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      const newB = repository.head('b');
      const newC = repository.head('c');

      expect(result).toEqual({
        exitCode: 0,
        stdout: `${first.stdout}Layer: changed 2 old=${oldB} new=${newB}\nLayer: base-only 3 old=${oldC} new=${newC}\n`,
        stderr: '',
      });

      expect(repository.head('b~1')).toBe(repository.head('a'));
      expect(repository.head('c~1')).toBe(newB);
    }),
  );
});

// `a` has a new commit, so both layers above would move unless one is held.
const makeMovedParent = () => {
  const repository = makeStackRepository();
  const nodes = stackPullRequests(repository);

  repository.commit('a', 'fix.txt', 'fix\n');

  return { repository, nodes };
};

const readHeads = (repository: StackRepository) => [repository.head('b'), repository.head('c')];

const changeSecond = (nodes: Record<string, unknown>[], changes: Record<string, unknown>) =>
  nodes.map((node) => (node['number'] === 2 ? { ...node, ...changes } : node));

const expectHeld = (reason: string) => ({
  exitCode: 1,
  stdout: `Layer: held 2 ${reason}\n`,
  stderr: '',
});

describe('fyr pr restack holds', () => {
  it.effect('holds a layer whose branch no worktree has', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      repository.runGit(['worktree', 'remove', repository.folders.b]);

      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('holds a layer whose worktree has a changed file', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      repository.write('b', 'b.txt', 'edited\n');

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('its worktree has uncommitted changes'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('holds a layer with an untracked file that the git config hides', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      repository.runGit(['config', 'status.showUntrackedFiles', 'no']);
      repository.write('b', 'new.txt', 'new\n');

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('its worktree has uncommitted changes'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect.each(['--assume-unchanged', '--skip-worktree'])(
    'holds a layer with an edit that %s hides from git status',
    (flag) =>
      Effect.gen(function* () {
        const { repository, nodes } = makeMovedParent();
        const heads = readHeads(repository);

        repository.runIn('b', ['update-index', flag, 'b.txt']);
        repository.write('b', 'b.txt', 'edited\n');

        const result = yield* restack(repository, ['1'], nodes);

        expect(result).toEqual(expectHeld('its worktree has uncommitted changes'));
        expect(readHeads(repository)).toEqual(heads);
      }),
  );

  it.effect('holds a layer with a submodule change that the git config hides', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const inSubmodule = runGitIn(join(repository.folders.b, 'sub'));

      repository.runIn('b', ['init', '--quiet', 'sub']);
      inSubmodule(['commit', '--quiet', '--allow-empty', '-m', 'first']);
      repository.runIn('b', ['add', 'sub']);
      repository.runIn('b', ['commit', '--quiet', '-m', 'add sub']);
      repository.runGit(['config', 'diff.ignoreSubmodules', 'all']);
      inSubmodule(['commit', '--quiet', '--allow-empty', '-m', 'second']);

      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('its worktree has uncommitted changes'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('holds a layer whose worktree is in a rebase', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const first = yield* restack(repository, ['1'], nodes);
      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual({
        exitCode: 1,
        stdout: `${first.stdout}Layer: held 2 a rebase is in progress in its worktree\n`,
        stderr: '',
      });

      expect(readHeads(repository)).toEqual(heads);
      expect(repository.runIn('b', ['diff', '--name-only', '--diff-filter=U'])).toBe('b.txt\n');
    }),
  );

  it.effect('holds a layer whose pull request head is a commit this repository lacks', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const headRefOid = 'f'.repeat(40);

      const result = yield* restack(repository, ['1'], changeSecond(nodes, { headRefOid }));

      expect(result).toEqual(
        expectHeld(`the branch b does not hold the pull request head ${headRefOid}`),
      );

      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('holds a layer whose branch does not descend from the pull request head', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const headRefOid = repository.head('c');

      const result = yield* restack(repository, ['1'], changeSecond(nodes, { headRefOid }));

      expect(result).toEqual(
        expectHeld(`the branch b does not hold the pull request head ${headRefOid}`),
      );

      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('moves a layer that has a commit its pull request lacks', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      repository.commit('b', 'more.txt', 'more\n');

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(repository.head('b~2')).toBe(repository.head('a'));
    }),
  );

  it.effect('holds a layer that comes from another repository', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const result = yield* restack(
        repository,
        ['1'],
        changeSecond(nodes, { isCrossRepository: true }),
      );

      expect(result).toEqual(expectHeld('it comes from another repository'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );
});

const changeNode = (
  nodes: Record<string, unknown>[],
  number: number,
  changes: Record<string, unknown>,
) => nodes.map((node) => (node['number'] === number ? { ...node, ...changes } : node));

const expectProblem = (problem: string) => ({
  exitCode: 2,
  stdout: '',
  stderr: `fyr: pr restack: ${problem}\n`,
});

const lockedRef = { branchProtectionRule: { id: 'rule' }, rules: rulesConnection([]) };

describe('fyr pr restack chain', () => {
  it.effect('refuses a fork above a layer before it moves anything', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const sibling = pullRequestNode(4, { baseRefName: 'b', headRefName: 'd' });

      const result = yield* restack(repository, ['1'], [...nodes, sibling]);

      expect(result).toEqual(
        expectProblem('the pull requests #3 and #4 are both on top of the branch b'),
      );

      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('refuses a pull request that is not open', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1'], changeNode(nodes, 1, { state: 'MERGED' }));

      expect(result).toEqual(expectProblem('#1 is merged, not open'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect.each([
    { name: 'without --until', restackArguments: ['1'] },
    { name: 'with --until on the last layer', restackArguments: ['1', '--until', '3'] },
  ])('refuses a chain that returns to the pull request $name', ({ restackArguments }) =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const cycle = changeNode(nodes, 1, { baseRefName: 'c' });

      const result = yield* restack(repository, restackArguments, cycle);

      expect(result).toEqual(expectProblem('the pull requests above #1 form a cycle'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('refuses a layer whose branch two open pull requests have', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const other = pullRequestNode(4, { headRefName: 'b' });

      const result = yield* restack(repository, ['1'], [...nodes, other]);

      expect(result).toEqual(
        expectProblem('the pull requests #2 and #4 have the same head branch b'),
      );

      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('prints nothing for a pull request with no layer above it', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      const result = yield* restack(repository, ['3'], nodes);

      expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    }),
  );

  it.effect('refuses an --until that is no layer above before it moves anything', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1', '--until', '9'], nodes);

      expect(result).toEqual(expectProblem('#9 is no layer above #1'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect.each([
    { name: 'of another author', changes: { author: { login: 'colleague' } } },
    { name: 'with a locked branch', changes: { headRef: lockedRef } },
  ])('leaves a pull request $name as it is', ({ changes }) =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const oldC = repository.head('c');

      const result = yield* restack(repository, ['1'], changeNode(nodes, 3, changes));

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^Layer: base-only 2 .*\n$/v);
      expect(repository.head('c')).toBe(oldC);
    }),
  );

  it.effect('leaves the default branch as it is', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const main = repository.head('main');
      const back = pullRequestNode(4, { baseRefName: 'c', headRefName: 'main' });

      const result = yield* restack(repository, ['1'], [...nodes, back]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^Layer: base-only 2 .*\nLayer: base-only 3 .*\n$/v);
      expect(repository.head('main')).toBe(main);
    }),
  );

  it.effect.each([
    { name: 'from another repository', changes: { isCrossRepository: true } },
    { name: 'with a locked branch', changes: { headRef: lockedRef } },
  ])('moves nothing above a pull request $name', ({ changes }) =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1'], changeNode(nodes, 1, changes));

      expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
      expect(readHeads(repository)).toEqual(heads);
    }),
  );
});

const isRebasing = (repository: StackRepository) =>
  repository.runIn('b', ['rev-parse', '--abbrev-ref', 'HEAD']) === 'HEAD\n';

describe('fyr pr restack on a failed read', () => {
  it.effect.each([
    {
      name: 'a gh call fails',
      makeRunGh: (): RunGh => () => {
        throw new Error('gh: connection refused');
      },
      message: 'gh: connection refused',
    },
    {
      name: 'GitHub holds more than one page of open pull requests',
      makeRunGh: (nodes: Record<string, unknown>[]) =>
        answerPullRequests(nodes, { hasNextPage: true }),
      message:
        "gh returned more than 100 entries in 'pullRequests', and fyr reads only the first 100",
    },
  ])('stops and moves nothing when $name', ({ makeRunGh, message }) =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const result = yield* restackWith(repository, ['1'], makeRunGh(nodes));

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: pr restack stopped: ${message}\n`,
      });

      expect(readHeads(repository)).toEqual(heads);
    }),
  );
});

describe('fyr pr restack git calls', () => {
  it.effect('leaves a rebase that stops for another reason than a conflict', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      repository.refuseWith('prepare-commit-msg');

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/^fyr: pr restack stopped: .*refused by prepare-commit-msg/sv);
      expect(isRebasing(repository)).toBe(true);
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('leaves a rebase that another process started before its own', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const runGit: RunGit = (gitArguments, environment) => {
        if (gitArguments.includes('--onto')) {
          // Stops at a `break`, with another base than the one of the restack.
          repository.runIn('b', ['-c', 'sequence.editor=echo break >', 'rebase', '-i', 'HEAD~1']);
        }

        return repository.runGit(gitArguments, environment);
      };

      const result = yield* restack({ ...repository, runGit }, ['1'], nodes);

      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/^fyr: pr restack stopped: .*rebase-merge/sv);
      expect(isRebasing(repository)).toBe(true);
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('rebases the layer branch when its worktree changes checkout after the lookup', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const oldB = repository.head('b');

      const runGit: RunGit = (gitArguments, environment) => {
        if (gitArguments.includes('--fork-point') && gitArguments.includes('refs/heads/a')) {
          repository.runIn('b', ['switch', '--quiet', '--create', 'elsewhere']);
        }

        return repository.runGit(gitArguments, environment);
      };

      const result = yield* restack({ ...repository, runGit }, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(repository.head('elsewhere')).toBe(oldB);
      expect(repository.head('b~1')).toBe(repository.head('a'));
    }),
  );

  it.effect('rebases a stale layer that a replace ref makes look current', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      repository.runGit(['replace', '--graft', repository.head('b'), repository.head('a')]);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^Layer: (?:base-only|changed) 2 /v);
    }),
  );

  it.effect('rebases a stale layer that a graft makes look current', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const oldB = repository.head('b');
      const gitPath = ['rev-parse', '--path-format=absolute', '--git-path', 'info/grafts'];
      const grafts = repository.runGit(gitPath).trim();

      writeFileSync(grafts, `${oldB} ${repository.head('a')}\n`);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^Layer: (?:base-only|changed) 2 /v);
      expect(repository.head('b')).not.toBe(oldB);
    }),
  );

  it.effect('lets no git call fetch a missing object', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const settings: (string | undefined)[] = [];

      const runGit: RunGit = (gitArguments, environment) => {
        settings.push(environment?.['GIT_NO_LAZY_FETCH']);

        return repository.runGit(gitArguments, environment);
      };

      yield* restack({ ...repository, runGit }, ['1'], nodes);
      resolveConflict(repository);

      const result = yield* restack({ ...repository, runGit }, ['1', '--continue'], nodes);

      expect(result.exitCode).toBe(0);
      expect(new Set(settings)).toEqual(new Set(['1']));
    }),
  );

  it.effect('moves no branch that is not a layer, also under rebase.updateRefs', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const oldB = repository.head('b');

      repository.runGit(['config', 'rebase.updateRefs', 'true']);
      repository.runGit(['branch', 'backup', 'b']);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(repository.head('backup')).toBe(oldB);
    }),
  );

  it.effect('reports the conflict when rerere has a resolution it would stage', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldB = repository.head('b');

      repository.runGit(['config', 'rerere.enabled', 'true']);
      repository.runGit(['config', 'rerere.autoUpdate', 'true']);

      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);
      repository.runIn('b', ['rerere']);
      repository.runIn('b', ['rebase', '--abort']);

      const result = yield* restack(repository, ['1'], nodes);

      expect(repository.head('b')).toBe(oldB);

      expect(result).toEqual({
        exitCode: 1,
        stdout: `${first.stdout}Layer: conflict 2 b.txt\n`,
        stderr: '',
      });
    }),
  );

  it.effect('uses the merge base when the reflog of the parent is gone', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      repository.runGit(['reflog', 'expire', '--expire=now', '--all']);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(repository.head('b~1')).toBe(repository.head('a'));
    }),
  );

  it.effect('stops when the pull request has no local branch', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      repository.runGit(['worktree', 'remove', repository.folders.a]);
      repository.runGit(['branch', '--quiet', '--delete', '--force', 'a']);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/^fyr: pr restack stopped: .*refs\/heads\/a/v);
      expect(readHeads(repository)).toEqual(heads);
    }),
  );
});

describe('fyr pr restack --continue', () => {
  it.effect('stops when no layer has a rebase in progress', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result).toEqual(expectProblem('no layer above #1 has a rebase in progress'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('continues no rebase for a layer that comes from another repository', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);

      const fork = changeSecond(nodes, { isCrossRepository: true });

      const result = yield* restack(repository, ['1', '--continue'], fork);

      expect(result).toEqual({
        exitCode: 2,
        stdout: first.stdout,
        stderr: 'fyr: pr restack: no layer above #1 has a rebase in progress\n',
      });

      expect(isRebasing(repository)).toBe(true);
    }),
  );

  it.effect('continues no rebase above the layer that --until names', () =>
    Effect.gen(function* () {
      const repository = makeStackRepository();
      const nodes = stackPullRequests(repository);

      repository.commit('b', 'c.txt', 'from b\n');

      const first = yield* restack(repository, ['1'], nodes);

      const result = yield* restack(repository, ['1', '--until', '2', '--continue'], nodes);

      expect(result).toEqual({
        exitCode: 2,
        stdout: first.stdout,
        stderr: 'fyr: pr restack: no layer above #1 has a rebase in progress\n',
      });

      expect(repository.runIn('c', ['diff', '--name-only', '--diff-filter=U'])).toBe('c.txt\n');
    }),
  );

  it.effect('reports the conflict again while a file is unresolved', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const first = yield* restack(repository, ['1'], nodes);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result).toEqual({
        exitCode: 1,
        stdout: `${first.stdout}Layer: conflict 2 b.txt\n`,
        stderr: '',
      });

      expect(isRebasing(repository)).toBe(true);
    }),
  );

  it.effect('holds a rebase that has an update of another branch queued', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldB = repository.head('b');

      repository.runGit(['branch', 'other', 'b']);

      expect(() => repository.runIn('b', ['-c', 'rebase.updateRefs=true', 'rebase', 'a'])).toThrow(
        'b.txt',
      );

      resolveConflict(repository);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result).toEqual(expectHeld('its rebase also moves other branches'));
      expect(repository.head('other')).toBe(oldB);
      expect(isRebasing(repository)).toBe(true);
    }),
  );

  it.effect('holds a rebase that would run a command after the pick', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldB = repository.head('b');

      repository.runGit(['branch', 'other', 'b']);

      expect(() =>
        repository.runIn('b', ['rebase', '--exec', 'git branch -f other HEAD', 'a']),
      ).toThrow('b.txt');

      resolveConflict(repository);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result).toEqual(expectHeld('its rebase runs other steps than picks'));
      expect(repository.head('other')).toBe(oldB);
      expect(repository.head('b')).toBe(oldB);
      expect(isRebasing(repository)).toBe(true);
    }),
  );

  it.effect('continues its own rebase of a layer with a merge under rebase.rebaseMerges', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();

      repository.runIn('b', ['switch', '--quiet', '--create', 'side']);
      repository.commit('b', 'side.txt', 'side\n');
      repository.runIn('b', ['switch', '--quiet', 'b']);
      repository.runIn('b', ['merge', '--quiet', '--no-ff', '--no-edit', 'side']);
      repository.runGit(['config', 'rebase.rebaseMerges', 'true']);

      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(first.stdout).toBe('Layer: conflict 2 b.txt\n');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Layer: changed 2 ');
    }),
  );

  it.effect('holds a rebase whose branch does not hold the pull request head', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldB = repository.head('b');
      const headRefOid = repository.head('c');
      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);

      const moved = changeSecond(nodes, { headRefOid });

      const result = yield* restack(repository, ['1', '--continue'], moved);

      expect(result).toEqual({
        exitCode: 1,
        stdout: `${first.stdout}Layer: held 2 the branch b does not hold the pull request head ${headRefOid}\n`,
        stderr: '',
      });

      expect(repository.head('b')).toBe(oldB);
      expect(isRebasing(repository)).toBe(true);
    }),
  );

  it.effect('keeps the resolved rebase when git cannot continue it', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();

      yield* restack(repository, ['1'], nodes);
      resolveConflict(repository);
      repository.refuseWith('prepare-commit-msg');

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/^fyr: pr restack stopped: .*refused by prepare-commit-msg/sv);
      expect(isRebasing(repository)).toBe(true);
      expect(repository.runIn('b', ['show', ':b.txt'])).toBe('resolved\n');
    }),
  );

  it.effect('prints the resolved layer as changed when its parent moved again', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const oldB = repository.head('b');
      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);
      repository.commit('a', 'later.txt', 'later\n');

      const result = yield* restack(repository, ['--continue', '1'], nodes);

      expect(result.exitCode).toBe(0);

      expect(result.stdout).toContain(
        `${first.stdout}Layer: changed 2 old=${oldB} new=${repository.head('b')}\n`,
      );

      expect(repository.head('b~1')).toBe(repository.head('a'));
    }),
  );
});

describe('fyr pr restack arguments', () => {
  it.effect.each([
    { restackArguments: [], problem: 'pr restack needs a pull request number' },
    { restackArguments: ['--continue'], problem: 'pr restack needs a pull request number' },
    { restackArguments: ['x'], problem: "'x' is not a pull request number" },
    { restackArguments: ['1', '2'], problem: "unexpected argument '2' for pr restack" },
    { restackArguments: ['1', '--push'], problem: "unknown option '--push' for pr restack" },
    { restackArguments: ['-x'], problem: "unknown option '-x' for pr restack" },
    {
      restackArguments: ['1', '--continue', '--continue'],
      problem: '--continue was given twice',
    },
    {
      restackArguments: ['1', '--until'],
      problem: 'pr restack --until needs a pull request number',
    },
    {
      restackArguments: ['1', '--until', '--continue'],
      problem: 'pr restack --until needs a pull request number',
    },
    { restackArguments: ['1', '--until', 'x'], problem: "'x' is not a pull request number" },
    {
      restackArguments: ['1', '--until', '2', '--until', '3'],
      problem: '--until was given twice',
    },
    { restackArguments: ['--until', '2'], problem: 'pr restack needs a pull request number' },
  ])('refuses the arguments $restackArguments', ({ restackArguments, problem }) =>
    Effect.gen(function* () {
      const result = yield* runCliEffect(
        ['pr', 'restack', ...restackArguments],
        unusedPaths,
        {},
      ).pipe(withRefusingGit, Effect.provide(NodeFileSystem.layer));

      expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
    }),
  );

  it.effect('refuses to run when GH_REPO names the repository', () =>
    Effect.gen(function* () {
      const result = yield* runCliEffect(['pr', 'restack', '1'], unusedPaths, {
        ghRepository: 'owner/name',
      }).pipe(withRefusingGit, Effect.provide(NodeFileSystem.layer));

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr:
          'fyr: pr restack reads the local repository, so it cannot run when GH_REPO is set\n',
      });
    }),
  );
});

describe('fyr pr restack worktrees', () => {
  it.effect('holds a layer whose worktree folder is gone', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      rmSync(repository.folders.b, { recursive: true });

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
    }),
  );

  it.effect.each([
    { name: 'on no branch', isLockedAndGone: false },
    { name: 'locked, on another branch, whose folder is gone', isLockedAndGone: true },
  ])('takes no worktree $name for a layer', ({ isLockedAndGone }) =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const other = join(repository.folders.b, '..', 'other');
      const checkout = isLockedAndGone ? ['-b', 'other'] : ['--detach'];

      repository.runGit(['worktree', 'remove', repository.folders.b]);
      repository.runGit(['worktree', 'add', '--quiet', ...checkout, other, 'main']);

      if (isLockedAndGone) {
        repository.runGit(['worktree', 'lock', other]);
        rmSync(other, { recursive: true });
      }

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
    }),
  );

  it.effect('holds a layer whose worktree folder has lost its link to the repository', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      rmSync(join(repository.folders.b, '.git'));

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
    }),
  );

  it.effect.each([
    { name: 'on no branch', checkout: ['--detach'], commit: 'main' },
    { name: 'on the layer branch', checkout: [], commit: 'b' },
  ])('skips a locked worktree $name whose folder is gone', ({ checkout, commit }) =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const other = join(repository.folders.b, '..', 'other');

      repository.runGit(['worktree', 'remove', repository.folders.b]);
      repository.runGit(['worktree', 'add', '--quiet', ...checkout, other, commit]);
      repository.runGit(['worktree', 'lock', other]);
      rmSync(other, { recursive: true });

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
    }),
  );

  it.effect('holds a layer whose locked worktree has lost its link to the repository', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);

      repository.runGit(['worktree', 'lock', repository.folders.b]);
      rmSync(join(repository.folders.b, '.git'));

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('holds a layer whose locked worktree inside the main checkout lost its link', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const main = join(repository.folders.b, '..', 'main');
      const nested = join(main, 'nested');

      repository.runGit(['worktree', 'remove', repository.folders.b]);
      repository.runGit(['worktree', 'add', '--quiet', nested, 'b']);
      writeFileSync(join(main, '.git', 'info', 'exclude'), 'nested\n');
      repository.runGit(['worktree', 'lock', nested]);
      rmSync(join(nested, '.git'));

      const result = yield* restack(repository, ['1'], nodes);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
      expect(readHeads(repository)).toEqual(heads);
    }),
  );

  it.effect('holds a layer whose locked worktree folder now holds another clone', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const heads = readHeads(repository);
      const folder = repository.folders.b;

      repository.runGit(['worktree', 'lock', folder]);
      rmSync(folder, { recursive: true });
      repository.runGit(['clone', '--quiet', '--branch', 'b', repository.folders.a, folder]);

      const runInClone = runGitIn(folder);
      const cloneHead = runInClone(['rev-parse', 'b']);
      const result = yield* restack(repository, ['1'], nodes);
      const cloneHeadAfter = runInClone(['rev-parse', 'b']);

      expect(result).toEqual(expectHeld('no worktree holds the branch b'));
      expect(readHeads(repository)).toEqual(heads);
      expect(cloneHeadAfter).toBe(cloneHead);
    }),
  );

  // git lists the main checkout of a submodule by its git folder, which holds no `.git` entry.
  it.effect('rebases a layer in a main checkout that git lists by its git folder', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const main = join(repository.folders.b, '..', 'main');
      const gitFolder = join(repository.folders.b, '..', 'store.git');

      repository.runGit(['worktree', 'remove', repository.folders.b]);
      repository.runGit(['switch', '--quiet', 'b']);
      repository.runGit(['init', '--quiet', '--separate-git-dir', gitFolder]);
      repository.runGit(['config', 'core.worktree', main]);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(repository.head('b~1')).toBe(repository.head('a'));
    }),
  );

  it.effect('finds no rebase to continue when a layer has no worktree', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      repository.runGit(['worktree', 'remove', repository.folders.b]);

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result).toEqual(expectProblem('no layer above #1 has a rebase in progress'));
    }),
  );
});

describe('fyr pr restack reports', () => {
  it.effect('prints the message of a hook that refuses the rebase before it starts', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      repository.refuseWith('pre-rebase');

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/^fyr: pr restack stopped: .*refused by pre-rebase/sv);
    }),
  );

  it.effect('prints a layer as changed when its parent already has one of its commits', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();
      const oldB = repository.head('b');

      repository.runIn('a', ['cherry-pick', oldB]);

      const result = yield* restack(repository, ['1'], nodes);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`Layer: changed 2 old=${oldB} new=${repository.head('b')}\n`);
    }),
  );

  it.effect('names every file in conflict', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();

      repository.commit('b', 'second.txt', 'from b\n');
      repository.runIn('b', ['reset', '--quiet', '--soft', 'HEAD~2']);
      repository.runIn('b', ['commit', '--quiet', '-m', 'both files']);
      repository.commit('a', 'second.txt', 'from a\n');

      const published = changeSecond(nodes, { headRefOid: repository.head('b') });

      const result = yield* restack(repository, ['1'], published);

      expect(result.stdout).toBe('Layer: conflict 2 b.txt, second.txt\n');
    }),
  );

  it.effect('reports a new conflict on a resolved layer whose parent moved again', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeConflict();
      const first = yield* restack(repository, ['1'], nodes);

      resolveConflict(repository);
      repository.commit('a', 'b.txt', 'from a again\n');

      const result = yield* restack(repository, ['1', '--continue'], nodes);

      expect(result).toEqual({
        exitCode: 1,
        stdout: `${first.stdout}Layer: conflict 2 b.txt\n`,
        stderr: '',
      });
    }),
  );

  it.effect('runs when GH_REPO is set but empty', () =>
    Effect.gen(function* () {
      const { repository, nodes } = makeMovedParent();

      const result = yield* restack(repository, ['1'], nodes, '');

      expect(result.exitCode).toBe(0);
    }),
  );
});
