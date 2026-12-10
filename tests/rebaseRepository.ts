import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

import type { RunGit } from '../src/core/git.ts';
import { CommandFailureError } from '../src/core/process.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

interface Repository {
  folder: string;
  runGit: RunGit;
  commit: (file: string, text: string, message: string) => string;
  head: () => string;
}

interface Rebase {
  repository: Repository;
  oldBase: string;
  oldHead: string;
  newBase: string;
}

// Git sets `GIT_` variables while a hook runs, and they would point every call at the repository of
// the hook. The owner's global config, such as `rebase.updateRefs`, would change what a rebase moves.
// A fixed author date keeps two commits made in different seconds the same.
const withoutGitVariables = Object.entries(process.env).filter(
  ([name]) => !name.startsWith('GIT_'),
);

export const gitEnvironment = {
  ...Object.fromEntries(withoutGitVariables),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fyr Test',
  GIT_AUTHOR_EMAIL: 'fyr@example.invalid',
  GIT_AUTHOR_DATE: '1700000000 +0000',
  GIT_COMMITTER_NAME: 'Fyr Test',
  GIT_COMMITTER_EMAIL: 'fyr@example.invalid',
};

export const runGitIn =
  (folder: string): RunGit =>
  (gitArguments, environment) => {
    const result = spawnSync('git', gitArguments, {
      cwd: folder,
      env: { ...gitEnvironment, ...environment },
      encoding: 'utf8',
    });

    if (result.error !== undefined) {
      throw new Error(`git could not start: ${result.error.message}`);
    }

    if (result.status !== 0) {
      const detail = result.stderr.trim() || `git exited with status ${String(result.status)}`;

      throw result.status === null
        ? new Error(detail)
        : new CommandFailureError(detail, result.status);
    }

    return result.stdout;
  };

export const twoLines = Array.from({ length: 12 }, (_, index) => `two ${String(index)}\n`);

const makeRepository = (): Repository => {
  const folder = makeTemporaryFolder('fyr-restack-');

  const runGit = runGitIn(folder);

  const head = () => runGit(['rev-parse', 'HEAD']).trim();

  const commit = (file: string, text: string, message: string) => {
    writeFileSync(join(folder, file), text);
    runGit(['add', file]);
    runGit(['commit', '--quiet', '-m', message]);

    return head();
  };

  runGit(['init', '--quiet', '--initial-branch=main']);
  commit('base.txt', 'base\n', 'base');

  return { folder, runGit, commit, head };
};

// Builds a branch of two commits on `base`, then moves `main` on with a commit of its own and
// rebases a copy of the branch onto it. The copy is checked out, and later commits land on it.
export const makeRebase = (): Rebase => {
  const repository = makeRepository();
  const oldBase = repository.head();

  repository.runGit(['switch', '--quiet', '--create', 'layer']);
  repository.commit('one.txt', 'one\n', 'add one');
  const oldHead = repository.commit('two.txt', twoLines.join(''), 'add two');

  repository.runGit(['switch', '--quiet', 'main']);
  const newBase = repository.commit('main.txt', 'main\n', 'move main');

  repository.runGit(['switch', '--quiet', '--create', 'rebased', oldHead]);
  repository.runGit(['rebase', '--quiet', '--onto', newBase, oldBase]);

  return { repository, oldBase, oldHead, newBase };
};
