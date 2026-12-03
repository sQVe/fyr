import { existsSync, lstatSync } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';

import { environmentWithoutGitVariables, runGit, withoutHooks } from '../git.ts';

const isOnDisk = (file: string) => {
  try {
    lstatSync(file);

    return true;
  } catch {
    return false;
  }
};

const clearFlags = async (
  root: string,
  environment: NodeJS.ProcessEnv,
  flag: string,
  paths: string[],
) => {
  if (paths.length > 0) {
    const input = paths.map((file) => `${file}\0`).join('');

    await runGit([...withoutHooks, 'update-index', flag, '-z', '--stdin'], {
      cwd: root,
      environment,
      input,
    });
  }
};

const clearIndexFlags = async (cwd: string, environment: NodeJS.ProcessEnv) => {
  const root = await runGit(['rev-parse', '--show-toplevel'], { cwd, environment });
  const listing = await runGit(['ls-files', '-v', '-z'], { cwd: root, environment });
  const entries = listing.split('\0').filter((entry) => entry.length > 2);

  const assumeUnchanged = entries
    .filter((entry) => /^[a-z] /u.test(entry))
    .map((entry) => entry.slice(2));

  const skipWorktreeOnDisk = entries
    .filter((entry) => /^[Ss] /u.test(entry))
    .map((entry) => entry.slice(2))
    .filter((file) => isOnDisk(path.join(root, file)));

  await clearFlags(root, environment, '--no-assume-unchanged', assumeUnchanged);
  await clearFlags(root, environment, '--no-skip-worktree', skipWorktreeOnDisk);
};

const writeTreeFromIndexCopy = async (
  cwd: string,
  environment: NodeJS.ProcessEnv,
  stageWorkingTree: boolean,
) => {
  const indexPath = await runGit(['rev-parse', '--git-path', 'index'], { cwd, environment });

  const gitDirectory = await runGit(['rev-parse', '--path-format=absolute', '--git-dir'], {
    cwd,
    environment,
  });

  const temporaryDirectory = await mkdtemp(path.join(gitDirectory, 'fyr-index-'));
  const temporaryIndex = path.join(temporaryDirectory, 'index');
  const copyEnvironment = { ...environment, GIT_INDEX_FILE: temporaryIndex };

  try {
    const index = path.resolve(cwd, indexPath);

    if (existsSync(index)) {
      await copyFile(index, temporaryIndex);
      // Git rereads a file whose timestamp is not older than the index, so a newer copy would
      // hide a same-size edit.
      const { atime, mtime } = await stat(index);

      await utimes(temporaryIndex, atime, mtime);
    }

    if (stageWorkingTree) {
      await clearIndexFlags(cwd, copyEnvironment);

      await runGit([...withoutHooks, 'add', '--all', '--sparse'], {
        cwd,
        environment: copyEnvironment,
      });
    }

    return await runGit([...withoutHooks, 'write-tree'], { cwd, environment: copyEnvironment });
  } finally {
    await rm(temporaryDirectory, { recursive: true });
  }
};

export const snapshotWorkingTree = (cwd: string): Promise<string> =>
  writeTreeFromIndexCopy(cwd, environmentWithoutGitVariables(), true);

export const snapshotStagedTree = (cwd: string, environment: NodeJS.ProcessEnv): Promise<string> =>
  writeTreeFromIndexCopy(cwd, environment, false);
