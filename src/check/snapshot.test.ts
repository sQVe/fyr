import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';

import { runGit } from '../git.ts';
import { snapshotStagedTree, snapshotWorkingTree } from './snapshot.ts';

let repository: string;

const git = (gitArguments: string[]): Promise<string> => runGit(gitArguments, { cwd: repository });

const writeFile = (name: string, content: string): void => {
  writeFileSync(path.join(repository, name), content);
};

const listTree = (tree: string): Promise<string> => git(['ls-tree', '-r', '--name-only', tree]);

beforeEach(async () => {
  repository = mkdtempSync(path.join(tmpdir(), 'fyr-snapshot-'));
  await git(['init', '--quiet', '--initial-branch=main']);
  await git(['config', 'user.name', 'Test']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'tag.gpgsign', 'false']);
  writeFile('.gitignore', 'ignored.txt\n');
  writeFile('tracked.txt', 'committed\n');
  await git(['add', '.']);
  await git(['commit', '--quiet', '--message', 'initial']);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repository, { recursive: true, force: true });
});

describe('snapshotWorkingTree', () => {
  test('includes unstaged edits and untracked files but not ignored files', async () => {
    writeFile('tracked.txt', 'edited\n');
    writeFile('untracked.txt', 'new\n');
    writeFile('ignored.txt', 'ignored\n');

    const tree = await snapshotWorkingTree(repository);

    expect(await listTree(tree)).toBe('.gitignore\ntracked.txt\nuntracked.txt');
    expect(await git(['show', `${tree}:tracked.txt`])).toBe('edited');
  });

  test('includes an edit to a file marked assume-unchanged and keeps the mark', async () => {
    await git(['update-index', '--assume-unchanged', 'tracked.txt']);
    writeFile('tracked.txt', 'edited\n');

    const tree = await snapshotWorkingTree(repository);

    expect(await git(['show', `${tree}:tracked.txt`])).toBe('edited');
    expect(await git(['ls-files', '-v', 'tracked.txt'])).toBe('h tracked.txt');
  });

  test('includes a same-size edit that keeps the timestamp the index recorded', async () => {
    const recorded = new Date('2026-01-01T00:00:00Z');
    const file = path.join(repository, 'tracked.txt');
    await git(['config', 'core.trustctime', 'false']);
    writeFile('tracked.txt', 'aaaa\n');
    utimesSync(file, recorded, recorded);
    await git(['add', 'tracked.txt']);
    utimesSync(path.join(repository, '.git/index'), recorded, recorded);
    writeFile('tracked.txt', 'bbbb\n');
    utimesSync(file, recorded, recorded);

    const tree = await snapshotWorkingTree(repository);

    expect(await git(['show', `${tree}:tracked.txt`])).toBe('bbbb');
  });

  test('includes an edit to a root file marked assume-unchanged when called from a subfolder', async () => {
    mkdirSync(path.join(repository, 'sub'));
    writeFile('sub/file.txt', 'sub\n');
    await git(['update-index', '--assume-unchanged', 'tracked.txt']);
    writeFile('tracked.txt', 'edited\n');

    const tree = await snapshotWorkingTree(path.join(repository, 'sub'));

    expect(await git(['show', `${tree}:tracked.txt`])).toBe('edited');
  });

  test('includes an edit to a file marked skip-worktree and keeps the mark', async () => {
    await git(['update-index', '--skip-worktree', 'tracked.txt']);
    writeFile('tracked.txt', 'edited\n');

    const tree = await snapshotWorkingTree(repository);

    expect(await git(['show', `${tree}:tracked.txt`])).toBe('edited');
    expect(await git(['ls-files', '-v', 'tracked.txt'])).toBe('S tracked.txt');
  });

  test('keeps files outside the sparse checkout and adds new files there', async () => {
    mkdirSync(path.join(repository, 'app'));
    mkdirSync(path.join(repository, 'other'));
    writeFile('app/main.js', 'app\n');
    writeFile('other/config.js', 'config\n');
    await git(['add', '.']);
    await git(['commit', '--quiet', '--message', 'add folders']);
    await git(['sparse-checkout', 'set', 'app']);
    mkdirSync(path.join(repository, 'other'));
    writeFile('other/new.js', 'new\n');

    const tree = await snapshotWorkingTree(repository);

    expect(await listTree(tree)).toBe(
      '.gitignore\napp/main.js\nother/config.js\nother/new.js\ntracked.txt',
    );
  });

  test('keeps a tracked file that matches an ignore pattern', async () => {
    writeFile('ignored.txt', 'tracked anyway\n');
    await git(['add', '--force', 'ignored.txt']);
    await git(['commit', '--quiet', '--message', 'track an ignored file']);

    const tree = await snapshotWorkingTree(repository);

    expect(await listTree(tree)).toBe('.gitignore\nignored.txt\ntracked.txt');
  });

  test('leaves the staged changes and the status of the checkout unchanged', async () => {
    writeFile('tracked.txt', 'staged\n');
    await git(['add', 'tracked.txt']);
    writeFile('tracked.txt', 'unstaged\n');
    writeFile('untracked.txt', 'new\n');
    const stagedBefore = await git(['diff', '--cached']);
    const statusBefore = await git(['status', '--porcelain']);

    await snapshotWorkingTree(repository);

    expect(await git(['diff', '--cached'])).toBe(stagedBefore);
    expect(await git(['status', '--porcelain'])).toBe(statusBefore);
  });

  test('does not run the post-index-change hook', async () => {
    const hooks = mkdtempSync(path.join(tmpdir(), 'fyr-hooks-'));

    onTestFinished(() => {
      rmSync(hooks, { recursive: true, force: true });
    });

    const marker = path.join(hooks, 'marker');
    writeFileSync(path.join(hooks, 'post-index-change'), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(path.join(hooks, 'post-index-change'), 0o755);
    await git(['config', 'core.hooksPath', hooks]);
    writeFile('untracked.txt', 'new\n');

    await snapshotWorkingTree(repository);

    expect(existsSync(marker)).toBe(false);
  });

  test('returns the same tree for the same content', async () => {
    writeFile('untracked.txt', 'new\n');

    const first = await snapshotWorkingTree(repository);
    const second = await snapshotWorkingTree(repository);

    expect(second).toBe(first);
  });

  test('keeps its content when a file changes after the snapshot', async () => {
    writeFile('tracked.txt', 'during the run\n');
    const tree = await snapshotWorkingTree(repository);

    writeFile('tracked.txt', 'after the snapshot\n');

    expect(await git(['show', `${tree}:tracked.txt`])).toBe('during the run');
  });

  test('removes its temporary index', async () => {
    const entriesBefore = readdirSync(path.join(repository, '.git'));

    await snapshotWorkingTree(repository);

    expect(readdirSync(path.join(repository, '.git'))).toEqual(entriesBefore);
  });

  test('leaves its temporary index out of the tree when TMPDIR is inside the checkout', async () => {
    const temporaryRoot = path.join(repository, 'tmp');
    mkdirSync(temporaryRoot);
    vi.stubEnv('TMPDIR', temporaryRoot);

    const first = await snapshotWorkingTree(repository);
    const second = await snapshotWorkingTree(repository);

    expect(await listTree(first)).toBe('.gitignore\ntracked.txt');
    expect(second).toBe(first);
  });
});

describe('snapshotStagedTree', () => {
  test('returns the tree of the index that GIT_INDEX_FILE names', async () => {
    const hookIndex = path.join(repository, '.git', 'hook-index');
    const hookEnvironment = { PATH: process.env['PATH'], GIT_INDEX_FILE: hookIndex };
    await runGit(['read-tree', 'HEAD'], { cwd: repository, environment: hookEnvironment });
    writeFile('staged.txt', 'staged\n');
    await runGit(['add', 'staged.txt'], { cwd: repository, environment: hookEnvironment });
    writeFile('tracked.txt', 'unstaged\n');

    const tree = await snapshotStagedTree(repository, hookEnvironment);

    expect(await listTree(tree)).toBe('.gitignore\nstaged.txt\ntracked.txt');
    expect(await git(['show', `${tree}:tracked.txt`])).toBe('committed');
  });

  test('reads the index that GIT_INDEX_FILE names when its name ends in a space', async () => {
    const hookIndex = path.join(repository, '.git', 'hook-index ');
    const hookEnvironment = { PATH: process.env['PATH'], GIT_INDEX_FILE: hookIndex };
    await runGit(['read-tree', 'HEAD'], { cwd: repository, environment: hookEnvironment });
    writeFile('staged.txt', 'staged\n');
    await runGit(['add', 'staged.txt'], { cwd: repository, environment: hookEnvironment });

    const tree = await snapshotStagedTree(repository, hookEnvironment);

    expect(await listTree(tree)).toBe('.gitignore\nstaged.txt\ntracked.txt');
  });

  test('leaves the index that GIT_INDEX_FILE names unchanged', async () => {
    const hookIndex = path.join(repository, '.git', 'hook-index');
    const hookEnvironment = { PATH: process.env['PATH'], GIT_INDEX_FILE: hookIndex };
    writeFile('staged.txt', 'staged\n');
    await runGit(['add', '.'], { cwd: repository, environment: hookEnvironment });
    const indexBefore = readFileSync(hookIndex);

    await snapshotStagedTree(repository, hookEnvironment);

    const indexAfter = readFileSync(hookIndex);

    expect(indexAfter.equals(indexBefore)).toBe(true);
  });
});
