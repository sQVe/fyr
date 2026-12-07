import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';

import { createCopy, defaultCacheHome, removeAbandonedCopies } from './copy.ts';
import type { GitOptions } from './git.ts';
import { environmentWithoutGitVariables, runGit, withoutHooks } from './git.ts';

const gitHooks = vi.hoisted(() => ({
  beforeWorktreeRemove: undefined as ((directory: string) => Promise<void>) | undefined,
}));

vi.mock(import('./git.ts'), async (importOriginal) => {
  const original = await importOriginal();

  const runGitWithHooks = async (gitArguments: string[], options: GitOptions): Promise<string> => {
    const [command, subcommand] = gitArguments;
    const directory = gitArguments.at(-1);

    if (command === 'worktree' && subcommand === 'remove' && directory !== undefined) {
      await gitHooks.beforeWorktreeRemove?.(directory);
    }

    return original.runGit(gitArguments, options);
  };

  return { ...original, runGit: runGitWithHooks };
});

let repository: string;
let cacheHome: string;

const git = (gitArguments: string[]): Promise<string> => runGit(gitArguments, { cwd: repository });

const writeFile = (name: string, content: string): void => {
  writeFileSync(path.join(repository, name), content);
};

const exitedProcessIdentifier = (): number => spawnSync('true').pid;

const relock = async (directory: string, reason: string): Promise<void> => {
  await git(['worktree', 'unlock', directory]);
  await git(['worktree', 'lock', '--reason', reason, directory]);
};

const listWorktrees = (): Promise<string> => git(['worktree', 'list', '--porcelain']);

const writeWorkingTree = async (cwd: string): Promise<string> => {
  const indexPath = await runGit(['rev-parse', '--git-path', 'index'], { cwd });
  const index = path.resolve(cwd, indexPath);
  const indexFolder = mkdtempSync(path.join(tmpdir(), 'fyr-index-'));
  const temporaryIndex = path.join(indexFolder, 'index');
  const environment = { ...environmentWithoutGitVariables(), GIT_INDEX_FILE: temporaryIndex };

  try {
    if (existsSync(index)) {
      copyFileSync(index, temporaryIndex);

      const { atime, mtime } = statSync(index);

      utimesSync(temporaryIndex, atime, mtime);
    }

    await runGit([...withoutHooks, 'add', '--all', '--sparse'], { cwd, environment });

    return await runGit([...withoutHooks, 'write-tree'], { cwd, environment });
  } finally {
    rmSync(indexFolder, { recursive: true, force: true });
  }
};

const repositoryCacheFolder = async (): Promise<string> => {
  const tree = await writeWorkingTree(repository);
  const copy = await createCopy({ cwd: repository, tree, cacheHome });
  await copy.remove();

  return path.dirname(copy.directory);
};

beforeEach(async () => {
  repository = mkdtempSync(path.join(tmpdir(), 'fyr-copy-'));
  cacheHome = mkdtempSync(path.join(tmpdir(), 'fyr-cache-'));
  await git(['init', '--quiet', '--initial-branch=main']);
  await git(['config', 'user.name', 'Test']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'tag.gpgsign', 'false']);
  writeFile('.gitignore', 'node_modules/\n');
  writeFile('tracked.txt', 'committed\n');
  await git(['add', '.']);
  await git(['commit', '--quiet', '--message', 'initial']);
});

afterEach(() => {
  gitHooks.beforeWorktreeRemove = undefined;
  vi.unstubAllEnvs();
  rmSync(repository, { recursive: true, force: true });
  rmSync(cacheHome, { recursive: true, force: true });
});

describe('createCopy', () => {
  test('checks out the snapshot tree on a detached HEAD in the cache', async () => {
    writeFile('tracked.txt', 'unstaged\n');
    writeFile('untracked.txt', 'new\n');
    const tree = await writeWorkingTree(repository);

    const { directory } = await createCopy({ cwd: repository, tree, cacheHome });

    const copyGit = (gitArguments: string[]): Promise<string> =>
      runGit(gitArguments, { cwd: directory });

    expect(path.dirname(path.dirname(directory))).toBe(path.join(cacheHome, 'fyr'));
    expect(path.basename(path.dirname(directory))).toMatch(/^[\da-f]{12}$/u);
    expect(await copyGit(['rev-parse', 'HEAD'])).toBe(await git(['rev-parse', 'HEAD']));
    expect(await copyGit(['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD');
    expect(await copyGit(['diff', '--cached', '--name-only', tree])).toBe('');
    expect(await copyGit(['diff', '--name-only'])).toBe('');
    expect(readFileSync(path.join(directory, 'tracked.txt'), 'utf8')).toBe('unstaged\n');
    expect(readFileSync(path.join(directory, 'untracked.txt'), 'utf8')).toBe('new\n');
  });

  test('copies the untracked files of a repository without commits or a git identity', async () => {
    const freshRepository = mkdtempSync(path.join(tmpdir(), 'fyr-copy-fresh-'));
    const emptyHome = mkdtempSync(path.join(tmpdir(), 'fyr-home-'));

    onTestFinished(() => {
      rmSync(freshRepository, { recursive: true, force: true });
      rmSync(emptyHome, { recursive: true, force: true });
    });

    vi.stubEnv('HOME', emptyHome);
    vi.stubEnv('XDG_CONFIG_HOME', emptyHome);
    await runGit(['init', '--quiet'], { cwd: freshRepository });
    await runGit(['config', 'user.useConfigOnly', 'true'], { cwd: freshRepository });
    writeFileSync(path.join(freshRepository, 'untracked.txt'), 'new\n');

    const copyContent = async (): Promise<string> => {
      const tree = await writeWorkingTree(freshRepository);
      const { directory } = await createCopy({ cwd: freshRepository, tree, cacheHome });

      return readFileSync(path.join(directory, 'untracked.txt'), 'utf8');
    };

    const content = copyContent();

    await expect(content).resolves.toBe('new\n');
  });

  test('does not sign the commit it makes for a repository without commits', async () => {
    const freshRepository = mkdtempSync(path.join(tmpdir(), 'fyr-copy-fresh-'));
    const signer = mkdtempSync(path.join(tmpdir(), 'fyr-signer-'));
    const marker = path.join(signer, 'marker');
    const program = path.join(signer, 'gpg');

    onTestFinished(() => {
      rmSync(freshRepository, { recursive: true, force: true });
      rmSync(signer, { recursive: true, force: true });
    });

    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(program, 0o755);
    vi.stubEnv('HOME', signer);
    vi.stubEnv('XDG_CONFIG_HOME', signer);
    await runGit(['init', '--quiet'], { cwd: freshRepository });
    await runGit(['config', 'commit.gpgsign', 'true'], { cwd: freshRepository });
    await runGit(['config', 'gpg.program', program], { cwd: freshRepository });
    writeFileSync(path.join(freshRepository, 'untracked.txt'), 'new\n');
    const tree = await writeWorkingTree(freshRepository);

    const copy = createCopy({ cwd: freshRepository, tree, cacheHome });

    await expect(copy).resolves.toHaveProperty('directory');
    expect(existsSync(marker)).toBe(false);
  });

  test('removes the new worktree when the tree cannot be checked out', async () => {
    const worktreesBefore = await listWorktrees();
    const missingBlob = 'a'.repeat(40);

    const treeWithMissingBlob = execFileSync('git', ['mktree', '--missing'], {
      cwd: repository,
      env: { PATH: process.env['PATH'] },
      encoding: 'utf8',
      input: `100644 blob ${missingBlob}\tmissing.txt\n`,
    }).trim();

    const copy = createCopy({ cwd: repository, tree: treeWithMissingBlob, cacheHome });

    await expect(copy).rejects.toThrow(
      `read-tree --reset -u --no-sparse-checkout ${treeWithMissingBlob} failed`,
    );

    expect(await listWorktrees()).toBe(worktreesBefore);
  });

  test('removes the run folder when git cannot register the worktree', async () => {
    const tree = await writeWorkingTree(repository);
    const repositoryDirectory = await repositoryCacheFolder();
    writeFile('.git/worktrees', 'not a folder\n');

    const copy = createCopy({ cwd: repository, tree, cacheHome });

    await expect(copy).rejects.toThrow('worktree add');
    expect(readdirSync(repositoryDirectory)).toEqual([]);
  });

  test('rejects a tree with a submodule before it registers a worktree', async () => {
    const commit = await git(['rev-parse', 'HEAD']);
    await git(['update-index', '--add', '--cacheinfo', `160000,${commit},vendor/library`]);
    const tree = await git(['write-tree']);
    const worktreesBefore = await listWorktrees();

    const copy = createCopy({ cwd: repository, tree, cacheHome });

    await expect(copy).rejects.toThrow('vendor/library');
    expect(await listWorktrees()).toBe(worktreesBefore);
  });

  test('reports a HEAD that cannot be read instead of copying without it', async () => {
    const tree = await writeWorkingTree(repository);
    writeFile('.git/refs/heads/main', 'not a commit\n');

    const copy = createCopy({ cwd: repository, tree, cacheHome });

    await expect(copy).rejects.toThrow('git rev-parse');
  });

  test('copies files outside the sparse checkout', async () => {
    mkdirSync(path.join(repository, 'app'));
    mkdirSync(path.join(repository, 'other'));
    writeFile('app/main.js', 'app\n');
    writeFile('other/config.js', 'config\n');
    await git(['add', '.']);
    await git(['commit', '--quiet', '--message', 'add folders']);
    await git(['sparse-checkout', 'set', 'app']);
    const tree = await writeWorkingTree(repository);

    const { directory } = await createCopy({ cwd: repository, tree, cacheHome });

    expect(readFileSync(path.join(directory, 'other/config.js'), 'utf8')).toBe('config\n');
  });

  test('keeps two copies of one checkout in separate directories', async () => {
    const tree = await writeWorkingTree(repository);

    const first = await createCopy({ cwd: repository, tree, cacheHome });
    const second = await createCopy({ cwd: repository, tree, cacheHome });

    expect(second.directory).not.toBe(first.directory);
    expect(path.dirname(second.directory)).toBe(path.dirname(first.directory));
    expect(readFileSync(path.join(first.directory, 'tracked.txt'), 'utf8')).toBe('committed\n');
    expect(readFileSync(path.join(second.directory, 'tracked.txt'), 'utf8')).toBe('committed\n');
  });

  test('keeps copies of different repositories in different folders', async () => {
    const otherRepository = mkdtempSync(path.join(tmpdir(), 'fyr-copy-other-'));
    await runGit(['clone', '--quiet', repository, otherRepository], { cwd: otherRepository });
    const tree = await writeWorkingTree(repository);

    const copy = await createCopy({ cwd: repository, tree, cacheHome });
    const otherCopy = await createCopy({ cwd: otherRepository, tree, cacheHome });

    rmSync(otherRepository, { recursive: true, force: true });
    expect(path.dirname(otherCopy.directory)).not.toBe(path.dirname(copy.directory));
  });

  test('does not run the post-checkout hook', async () => {
    const hooks = mkdtempSync(path.join(tmpdir(), 'fyr-hooks-'));
    const marker = path.join(hooks, 'marker');
    writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(path.join(hooks, 'post-checkout'), 0o755);
    await git(['config', 'core.hooksPath', hooks]);
    const tree = await writeWorkingTree(repository);

    await createCopy({ cwd: repository, tree, cacheHome });

    const hookRan = existsSync(marker);
    rmSync(hooks, { recursive: true, force: true });
    expect(hookRan).toBe(false);
  });

  test('does not run the post-index-change hook', async () => {
    const hooks = mkdtempSync(path.join(tmpdir(), 'fyr-hooks-'));

    onTestFinished(() => {
      rmSync(hooks, { recursive: true, force: true });
    });

    const tree = await writeWorkingTree(repository);
    const marker = path.join(hooks, 'marker');
    writeFileSync(path.join(hooks, 'post-index-change'), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(path.join(hooks, 'post-index-change'), 0o755);
    await git(['config', 'core.hooksPath', hooks]);

    await createCopy({ cwd: repository, tree, cacheHome });

    expect(existsSync(marker)).toBe(false);
  });

  test('leaves the checkout, its index and its node_modules unchanged', async () => {
    mkdirSync(path.join(repository, 'node_modules'));
    writeFile('node_modules/marker', 'installed\n');
    writeFile('tracked.txt', 'staged\n');
    await git(['add', 'tracked.txt']);
    writeFile('tracked.txt', 'unstaged\n');
    writeFile('untracked.txt', 'new\n');
    const tree = await writeWorkingTree(repository);
    const stagedBefore = await git(['diff', '--cached']);
    const statusBefore = await git(['status', '--porcelain', '--ignored']);

    const { directory } = await createCopy({ cwd: repository, tree, cacheHome });

    expect(existsSync(path.join(directory, 'node_modules'))).toBe(false);
    expect(await git(['diff', '--cached'])).toBe(stagedBefore);
    expect(await git(['status', '--porcelain', '--ignored'])).toBe(statusBefore);
    expect(readFileSync(path.join(repository, 'tracked.txt'), 'utf8')).toBe('unstaged\n');
    expect(readFileSync(path.join(repository, 'node_modules/marker'), 'utf8')).toBe('installed\n');
  });
});

describe('the default cache home', () => {
  test('is XDG_CACHE_HOME when it is set', async () => {
    vi.stubEnv('XDG_CACHE_HOME', cacheHome);
    const tree = await writeWorkingTree(repository);

    const { directory } = await createCopy({ cwd: repository, tree });

    expect(path.dirname(path.dirname(directory))).toBe(path.join(cacheHome, 'fyr'));
  });

  test('is .cache in the home directory when XDG_CACHE_HOME is unset or empty', () => {
    const unset = defaultCacheHome({}, '/home/someone');
    const empty = defaultCacheHome({ XDG_CACHE_HOME: '' }, '/home/someone');

    expect({ unset, empty }).toEqual({
      unset: '/home/someone/.cache',
      empty: '/home/someone/.cache',
    });
  });

  test('is .cache in the home directory when XDG_CACHE_HOME is relative', () => {
    const cache = defaultCacheHome({ XDG_CACHE_HOME: 'relative/cache' }, '/home/someone');

    expect(cache).toBe('/home/someone/.cache');
  });

  test('rejects a cache home inside a checkout of the repository', async () => {
    const tree = await writeWorkingTree(repository);
    const worktreesBefore = await listWorktrees();
    const insideCheckout = path.join(repository, '.cache');

    const copy = createCopy({ cwd: repository, tree, cacheHome: insideCheckout });

    await expect(copy).rejects.toThrow(insideCheckout);
    expect(await listWorktrees()).toBe(worktreesBefore);
    expect(existsSync(insideCheckout)).toBe(false);
  });

  test('rejects a cache home that links into a checkout of the repository', async () => {
    const links = mkdtempSync(path.join(tmpdir(), 'fyr-links-'));

    onTestFinished(() => {
      rmSync(links, { recursive: true, force: true });
    });

    const linkedCacheHome = path.join(links, 'cache');
    symlinkSync(repository, linkedCacheHome);
    const tree = await writeWorkingTree(repository);

    const copy = createCopy({ cwd: repository, tree, cacheHome: linkedCacheHome });

    await expect(copy).rejects.toThrow(linkedCacheHome);
    expect(existsSync(path.join(repository, 'fyr'))).toBe(false);
  });

  test('rejects a cache folder that a link below the cache home puts inside a checkout', async () => {
    const target = path.join(repository, 'linked-target');
    mkdirSync(target);
    symlinkSync(target, path.join(cacheHome, 'fyr'));
    const tree = await writeWorkingTree(repository);

    const copy = createCopy({ cwd: repository, tree, cacheHome });

    await expect(copy).rejects.toThrow(repository);
    expect(readdirSync(target)).toEqual([]);
  });

  test('rejects a relative cache home before it registers a worktree', async () => {
    const tree = await writeWorkingTree(repository);
    const worktreesBefore = await listWorktrees();

    const copy = createCopy({ cwd: repository, tree, cacheHome: 'relative-cache' });

    await expect(copy).rejects.toThrow('relative-cache');
    expect(await listWorktrees()).toBe(worktreesBefore);
    expect(existsSync(path.join(repository, 'relative-cache'))).toBe(false);
  });
});

describe('remove', () => {
  test('deletes the locked copy and its worktree entry', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });

    await copy.remove();

    expect(existsSync(copy.directory)).toBe(false);
    expect(await listWorktrees()).not.toContain(copy.directory);
  });
});

describe('removeAbandonedCopies', () => {
  test('removes a copy whose process has exited', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });
    await relock(copy.directory, `fyr ${exitedProcessIdentifier()}`);

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    expect(existsSync(copy.directory)).toBe(false);
    expect(await listWorktrees()).not.toContain(copy.directory);
  });

  test('removes the entry of an abandoned copy whose directory is gone', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });
    await relock(copy.directory, `fyr ${exitedProcessIdentifier()}`);
    rmSync(copy.directory, { recursive: true, force: true });

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    expect(await listWorktrees()).not.toContain(copy.directory);
  });

  test('removes an abandoned copy when the cache home is a symbolic link', async () => {
    const links = mkdtempSync(path.join(tmpdir(), 'fyr-links-'));

    onTestFinished(() => {
      rmSync(links, { recursive: true, force: true });
    });

    const linkedCacheHome = path.join(links, 'linked-cache');
    symlinkSync(cacheHome, linkedCacheHome);
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome: linkedCacheHome });
    await relock(copy.directory, `fyr ${exitedProcessIdentifier()}`);

    await removeAbandonedCopies({ cwd: repository, cacheHome: linkedCacheHome });

    expect(existsSync(copy.directory)).toBe(false);
  });

  test('keeps a copy whose process still runs', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    expect(existsSync(copy.directory)).toBe(true);
    expect(await listWorktrees()).toContain(`locked fyr ${process.pid}`);
  });

  test('keeps a copy whose process belongs to another user', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });
    await relock(copy.directory, 'fyr 1');

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    expect(existsSync(copy.directory)).toBe(true);
  });

  test('keeps worktrees that fyr did not lock', async () => {
    const repositoryDirectory = await repositoryCacheFolder();
    const lockedByOther = path.join(repositoryDirectory, 'locked-by-other');
    const unlocked = path.join(repositoryDirectory, 'unlocked');
    await git(['worktree', 'add', '--detach', '--lock', '--reason', 'in use', lockedByOther]);
    await git(['worktree', 'add', '--detach', unlocked]);

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    expect(existsSync(lockedByOther)).toBe(true);
    expect(existsSync(unlocked)).toBe(true);
  });

  test('keeps a worktree outside the cache folder that fyr seems to have locked', async () => {
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'fyr-elsewhere-'));
    const outside = path.join(elsewhere, 'worktree');
    await git(['worktree', 'add', '--detach', outside]);
    await git(['worktree', 'lock', '--reason', `fyr ${exitedProcessIdentifier()}`, outside]);

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    const kept = existsSync(outside);
    rmSync(elsewhere, { recursive: true, force: true });
    expect(kept).toBe(true);
  });

  test('reads a worktree path that contains a newline as one path', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });
    const forged = `${copy.directory}-forged\nlocked fyr ${exitedProcessIdentifier()}`;
    await git(['worktree', 'add', '--detach', forged]);

    const cleanup = removeAbandonedCopies({ cwd: repository, cacheHome });

    await expect(cleanup).resolves.toBeUndefined();

    expect(existsSync(forged)).toBe(true);
    expect(existsSync(copy.directory)).toBe(true);
  });

  test('keeps the entry of a worktree locked for another reason whose directory is gone', async () => {
    const lockedByOther = path.join(await repositoryCacheFolder(), 'locked-by-other');

    await git([
      'worktree',
      'add',
      '--detach',
      '--lock',
      '--reason',
      'on a removable disk',
      lockedByOther,
    ]);

    rmSync(lockedByOther, { recursive: true, force: true });

    await removeAbandonedCopies({ cwd: repository, cacheHome });

    expect(await listWorktrees()).toContain(`worktree ${lockedByOther}`);
  });

  test('removes the other abandoned copies when one cannot be removed', async () => {
    mkdirSync(path.join(repository, 'many'));

    for (let index = 0; index < 2000; index += 1) {
      writeFile(`many/${index}.txt`, `${index}\n`);
    }

    const tree = await writeWorkingTree(repository);
    const stuck = await createCopy({ cwd: repository, tree, cacheHome });
    const removable = await createCopy({ cwd: repository, tree, cacheHome });
    await relock(stuck.directory, `fyr ${exitedProcessIdentifier()}`);
    await relock(removable.directory, `fyr ${exitedProcessIdentifier()}`);
    writeFileSync(path.join(stuck.directory, '.git'), 'not a git file\n');

    const cleanup = removeAbandonedCopies({ cwd: repository, cacheHome });

    await expect(cleanup).rejects.toThrow(stuck.directory);
    expect(existsSync(removable.directory)).toBe(false);
    expect(await listWorktrees()).not.toContain(removable.directory);
  });

  test('succeeds when another run removes an abandoned copy first', async () => {
    const tree = await writeWorkingTree(repository);
    const copy = await createCopy({ cwd: repository, tree, cacheHome });
    await relock(copy.directory, `fyr ${exitedProcessIdentifier()}`);

    gitHooks.beforeWorktreeRemove = async (directory) => {
      gitHooks.beforeWorktreeRemove = undefined;
      await git(['worktree', 'remove', '--force', '--force', directory]);
    };

    const cleanup = removeAbandonedCopies({ cwd: repository, cacheHome });

    await expect(cleanup).resolves.toBeUndefined();
    expect(await listWorktrees()).not.toContain(copy.directory);
  });

  test('reports each copy it could not remove on its own line', async () => {
    const tree = await writeWorkingTree(repository);
    const first = await createCopy({ cwd: repository, tree, cacheHome });
    const second = await createCopy({ cwd: repository, tree, cacheHome });

    for (const copy of [first, second]) {
      await relock(copy.directory, `fyr ${exitedProcessIdentifier()}`);
      writeFileSync(path.join(copy.directory, '.git'), 'not a git file\n');
    }

    const failure = await removeAbandonedCopies({ cwd: repository, cacheHome }).catch(
      (error: unknown) => error,
    );

    const message = failure instanceof Error ? failure.message : '';
    const failedRemovals = message.match(/^Error: git worktree remove /gmu);
    expect(failedRemovals).toHaveLength(2);
  });
});

describe('inside a git hook', () => {
  test('ignores inherited GIT_DIR and GIT_INDEX_FILE', async () => {
    const tree = await writeWorkingTree(repository);
    vi.stubEnv('GIT_DIR', path.join(repository, 'missing-git-dir'));
    vi.stubEnv('GIT_INDEX_FILE', path.join(repository, 'missing-index'));

    const kept = await createCopy({ cwd: repository, tree, cacheHome });
    const removed = await createCopy({ cwd: repository, tree, cacheHome });
    await relock(removed.directory, `fyr ${exitedProcessIdentifier()}`);
    await removeAbandonedCopies({ cwd: repository, cacheHome });
    await kept.remove();

    expect(existsSync(kept.directory)).toBe(false);
    expect(existsSync(removed.directory)).toBe(false);
    expect(await git(['diff', '--cached', '--name-only'])).toBe('');
  });
});
