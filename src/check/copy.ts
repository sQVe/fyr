import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { env, kill, pid } from 'node:process';

import { environmentWithoutGitVariables, runGit, withoutHooks } from '../git.ts';

export interface CreateCopyOptions {
  cwd: string;
  tree: string;
  cacheHome?: string;
}

export interface Copy {
  directory: string;
  remove: () => Promise<void>;
}

interface Worktree {
  directory: string | undefined;
  lockingProcess: string | undefined;
}

export interface RemoveAbandonedCopiesOptions {
  cwd: string;
  cacheHome?: string;
}

export const defaultCacheHome = (environment: NodeJS.ProcessEnv, homeDirectory: string): string => {
  const xdgCacheHome = environment['XDG_CACHE_HOME'];

  if (xdgCacheHome === undefined || !path.isAbsolute(xdgCacheHome)) {
    return path.join(homeDirectory, '.cache');
  }

  return xdgCacheHome;
};

const resolveCacheHome = (cacheHome: string | undefined) => {
  const resolved = cacheHome ?? defaultCacheHome(env, homedir());

  if (!path.isAbsolute(resolved)) {
    throw new Error(`The cache home ${resolved} is not an absolute path`);
  }

  return resolved;
};

const repositoryHashLength = 12;

const repositoryCachePath = async (cwd: string, cacheHome: string) => {
  const commonDirectory = await runGit(
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd },
  );

  const repositoryHash = createHash('sha256')
    .update(commonDirectory)
    .digest('hex')
    .slice(0, repositoryHashLength);

  return path.join(cacheHome, 'fyr', repositoryHash);
};

const createDirectory = async (directory: string) => {
  await mkdir(directory, { recursive: true });

  return realpath(directory);
};

const removeWorktree = async (cwd: string, directory: string) => {
  await runGit(['worktree', 'remove', '--force', '--force', directory], { cwd });
};

const snapshotIdentity = {
  GIT_AUTHOR_NAME: 'fyr',
  GIT_AUTHOR_EMAIL: 'fyr@localhost',
  GIT_COMMITTER_NAME: 'fyr',
  GIT_COMMITTER_EMAIL: 'fyr@localhost',
};

const isUnbornHead = async (cwd: string) => {
  try {
    await runGit(['symbolic-ref', '--quiet', 'HEAD'], { cwd });
  } catch {
    return false;
  }

  try {
    await runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd });

    return false;
  } catch {
    return true;
  }
};

const baseCommit = async (cwd: string, tree: string) => {
  try {
    return await runGit(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd });
  } catch (error) {
    if (!(await isUnbornHead(cwd))) {
      throw error;
    }

    const environment = { ...environmentWithoutGitVariables(), ...snapshotIdentity };

    return runGit(['commit-tree', '--no-gpg-sign', tree, '-m', 'fyr snapshot'], {
      cwd,
      environment,
    });
  }
};

const gitlinkMode = '160000';

const rejectSubmodules = async (cwd: string, tree: string) => {
  const entries = await runGit(['ls-tree', '-r', '-z', tree], { cwd });

  const submodules = entries
    .split('\0')
    .filter((entry) => entry.startsWith(`${gitlinkMode} `))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));

  if (submodules.length > 0) {
    throw new Error(`fyr cannot copy a tree with submodules: ${submodules.join(', ')}`);
  }
};

const lockingProcessPattern = /^locked fyr (\d+)$/u;

const processHasExited = (processIdentifier: number) => {
  try {
    kill(processIdentifier, 0);

    return false;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH';
  }
};

const parseWorktreeList = (worktreeList: string) =>
  worktreeList
    .split('\0\0')
    .map((block) => block.split('\0'))
    .map((fields) => ({
      directory: fields.find((field) => field.startsWith('worktree '))?.slice('worktree '.length),
      lockingProcess: fields.map((field) => lockingProcessPattern.exec(field)?.[1]).find(Boolean),
    }));

const isCopyOfRepository = (
  worktree: Worktree,
  repositoryDirectory: string,
): worktree is Worktree & { directory: string } =>
  worktree.directory !== undefined && path.dirname(worktree.directory) === repositoryDirectory;

const isAbandonedCopy = (
  worktree: Worktree,
  repositoryDirectory: string,
): worktree is Worktree & { directory: string } =>
  isCopyOfRepository(worktree, repositoryDirectory) &&
  worktree.lockingProcess !== undefined &&
  processHasExited(Number(worktree.lockingProcess));

const listWorktrees = async (cwd: string) =>
  parseWorktreeList(await runGit(['worktree', 'list', '--porcelain', '-z'], { cwd }));

const resolveExistingPrefix = async (directory: string): Promise<string> => {
  try {
    return await realpath(directory);
  } catch {
    const parent = path.dirname(directory);

    if (parent === directory) {
      return directory;
    }

    return path.join(await resolveExistingPrefix(parent), path.basename(directory));
  }
};

const isInside = (directory: string, ancestor: string) => {
  const relative = path.relative(ancestor, directory);

  const isBelow =
    !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);

  return relative === '' || isBelow;
};

const rejectCacheInsideCheckout = async (cwd: string, cacheDirectory: string) => {
  const resolvedCacheDirectory = await resolveExistingPrefix(cacheDirectory);
  const worktrees = await listWorktrees(cwd);

  const checkouts = await Promise.all(
    worktrees.flatMap((worktree) =>
      worktree.directory === undefined ? [] : [resolveExistingPrefix(worktree.directory)],
    ),
  );

  const checkout = checkouts.find((directory) => isInside(resolvedCacheDirectory, directory));

  if (checkout !== undefined) {
    throw new Error(`The cache folder ${cacheDirectory} is inside the checkout ${checkout}`);
  }
};

export const createCopy = async (options: CreateCopyOptions): Promise<Copy> => {
  const { cwd, tree } = options;
  const cacheHome = resolveCacheHome(options.cacheHome);

  const cachePath = await repositoryCachePath(cwd, cacheHome);

  await rejectCacheInsideCheckout(cwd, cachePath);
  await rejectSubmodules(cwd, tree);
  const commit = await baseCommit(cwd, tree);
  const repositoryDirectory = await createDirectory(cachePath);
  const directory = await mkdtemp(path.join(repositoryDirectory, 'run-'));
  const lockOptions = ['--lock', '--reason', `fyr ${pid}`];
  const addArguments = ['--detach', '--no-checkout', ...lockOptions, directory, commit];

  try {
    await runGit([...withoutHooks, 'worktree', 'add', ...addArguments], { cwd });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });

    throw error;
  }

  try {
    await runGit([...withoutHooks, 'read-tree', '--reset', '-u', '--no-sparse-checkout', tree], {
      cwd: directory,
    });
  } catch (error) {
    await removeWorktree(cwd, directory);

    throw error;
  }

  return { directory, remove: () => removeWorktree(cwd, directory) };
};

const removeAbandonedCopy = async (cwd: string, directory: string) => {
  try {
    await removeWorktree(cwd, directory);
  } catch (error) {
    const worktrees = await listWorktrees(cwd);

    if (worktrees.some((worktree) => worktree.directory === directory)) {
      throw error;
    }
  }
};

export const removeAbandonedCopies = async (
  options: RemoveAbandonedCopiesOptions,
): Promise<void> => {
  const { cwd } = options;
  const cacheHome = resolveCacheHome(options.cacheHome);
  const repositoryDirectory = await createDirectory(await repositoryCachePath(cwd, cacheHome));
  const worktrees = await listWorktrees(cwd);

  const directories = worktrees
    .filter((worktree) => isAbandonedCopy(worktree, repositoryDirectory))
    .map((worktree) => worktree.directory);

  const removals = directories.map((directory) => removeAbandonedCopy(cwd, directory));
  const results = await Promise.allSettled(removals);

  const failures = results.flatMap((result): unknown[] =>
    result.status === 'rejected' ? [result.reason] : [],
  );

  if (failures.length > 0) {
    const messages = failures.map(String);

    throw new AggregateError(failures, messages.join('\n'));
  }
};
