import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { env, kill, pid } from 'node:process';

import { environmentWithoutGitVariables, runGit } from '../git.ts';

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

const resolveCacheHome = (cacheHome: string | undefined): string => {
  const resolved = cacheHome ?? defaultCacheHome(env, homedir());

  if (!path.isAbsolute(resolved)) {
    throw new Error(`The cache home ${resolved} is not an absolute path`);
  }

  return resolved;
};

const repositoryHashLength = 12;

const repositoryCacheDirectory = async (cwd: string, cacheHome: string): Promise<string> => {
  const commonDirectory = await runGit(
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd },
  );

  const repositoryHash = createHash('sha256')
    .update(commonDirectory)
    .digest('hex')
    .slice(0, repositoryHashLength);

  const directory = path.join(cacheHome, 'fyr', repositoryHash);

  await mkdir(directory, { recursive: true });

  return realpath(directory);
};

const removeWorktree = async (cwd: string, directory: string): Promise<void> => {
  await runGit(['worktree', 'remove', '--force', '--force', directory], { cwd });
};

const snapshotIdentity = {
  GIT_AUTHOR_NAME: 'fyr',
  GIT_AUTHOR_EMAIL: 'fyr@localhost',
  GIT_COMMITTER_NAME: 'fyr',
  GIT_COMMITTER_EMAIL: 'fyr@localhost',
};

const baseCommit = async (cwd: string, tree: string): Promise<string> => {
  try {
    return await runGit(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd });
  } catch {
    const environment = { ...environmentWithoutGitVariables(), ...snapshotIdentity };

    return runGit(['commit-tree', '--no-gpg-sign', tree, '-m', 'fyr snapshot'], {
      cwd,
      environment,
    });
  }
};

export const createCopy = async (options: CreateCopyOptions): Promise<Copy> => {
  const { cwd, tree } = options;
  const cacheHome = resolveCacheHome(options.cacheHome);
  const commit = await baseCommit(cwd, tree);
  const repositoryDirectory = await repositoryCacheDirectory(cwd, cacheHome);
  const directory = await mkdtemp(path.join(repositoryDirectory, 'run-'));
  const lockOptions = ['--lock', '--reason', `fyr ${pid}`];
  const addArguments = ['--detach', '--no-checkout', ...lockOptions, directory, commit];

  await runGit(['worktree', 'add', ...addArguments], { cwd });

  try {
    await runGit(['read-tree', '--reset', '-u', tree], { cwd: directory });
  } catch (error) {
    await removeWorktree(cwd, directory);

    throw error;
  }

  return { directory, remove: () => removeWorktree(cwd, directory) };
};

const lockingProcessPattern = /^locked fyr (\d+)$/u;

const processHasExited = (processIdentifier: number): boolean => {
  try {
    kill(processIdentifier, 0);

    return false;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH';
  }
};

const parseWorktreeList = (worktreeList: string): Worktree[] =>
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

const listWorktrees = async (cwd: string): Promise<Worktree[]> =>
  parseWorktreeList(await runGit(['worktree', 'list', '--porcelain', '-z'], { cwd }));

const removeAbandonedCopy = async (cwd: string, directory: string): Promise<void> => {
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
  const repositoryDirectory = await repositoryCacheDirectory(cwd, cacheHome);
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
