import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { environmentWithoutGitVariables, runGit } from '../git.ts';

const writeTreeFromIndexCopy = async (
  cwd: string,
  environment: NodeJS.ProcessEnv,
  stageWorkingTree: boolean,
): Promise<string> => {
  const indexPath = await runGit(['rev-parse', '--git-path', 'index'], { cwd, environment });
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'fyr-index-'));
  const temporaryIndex = path.join(temporaryDirectory, 'index');
  const copyEnvironment = { ...environment, GIT_INDEX_FILE: temporaryIndex };

  try {
    const index = path.resolve(cwd, indexPath);

    if (existsSync(index)) {
      await copyFile(index, temporaryIndex);
    }

    if (stageWorkingTree) {
      await runGit(['add', '--all'], { cwd, environment: copyEnvironment });
    }

    return await runGit(['write-tree'], { cwd, environment: copyEnvironment });
  } finally {
    await rm(temporaryDirectory, { recursive: true });
  }
};

export const snapshotWorkingTree = (cwd: string): Promise<string> =>
  writeTreeFromIndexCopy(cwd, environmentWithoutGitVariables(), true);

export const snapshotStagedTree = (cwd: string, environment: NodeJS.ProcessEnv): Promise<string> =>
  writeTreeFromIndexCopy(cwd, environment, false);
