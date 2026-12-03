import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';

import { environmentWithoutGitVariables, runGit, withoutHooks } from '../git.ts';

const clearAssumeUnchanged = async (cwd: string, environment: NodeJS.ProcessEnv) => {
  const entries = await runGit(['ls-files', '-v', '-z'], { cwd, environment });

  const paths = entries
    .split('\0')
    .filter((entry) => /^[a-z] /u.test(entry))
    .map((entry) => entry.slice(2));

  if (paths.length > 0) {
    await runGit([...withoutHooks, 'update-index', '--no-assume-unchanged', '--', ...paths], {
      cwd,
      environment,
    });
  }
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
      await clearAssumeUnchanged(cwd, copyEnvironment);
      await runGit([...withoutHooks, 'add', '--all'], { cwd, environment: copyEnvironment });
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
