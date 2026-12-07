import { devNull } from 'node:os';
import { join } from 'node:path';

import { exitedWithStatusOne } from '../../git.ts';
import type { RunGit } from '../../git.ts';

// A push sends the original objects and history, so reads must ignore replacements and grafts.
const readGit = (gitArguments: string[], runGit: RunGit): string =>
  runGit(['--no-replace-objects', ...gitArguments], { GIT_GRAFT_FILE: devNull });

// Every worktree of a repository shares this folder, so they share the lock of a pull request too.
export const findLockFolder = (runGit: RunGit): string => {
  const output = readGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], runGit);

  // git ends its answer with one line feed. Any other space at an end belongs to the name.
  const gitFolder = output.replace(/\n$/u, '');

  return join(gitFolder, 'fyr', 'pr-feedback');
};

const resolveObject = (revision: string, runGit: RunGit): string | undefined => {
  try {
    const output = readGit(
      ['rev-parse', '--verify', '--quiet', '--end-of-options', revision],
      runGit,
    );

    return output.trim();
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return undefined;
    }

    throw error;
  }
};

// The full SHA of the commit that `name` names, when the repository holds one.
export const resolveCommit = (name: string, runGit: RunGit): string | undefined =>
  resolveObject(`${name}^{commit}`, runGit);

export const isTagObject = (sha: string, runGit: RunGit): boolean =>
  resolveObject(`${sha}^{tag}`, runGit) === sha;

export const isAncestor = (ancestor: string, descendant: string, runGit: RunGit): boolean => {
  try {
    readGit(['merge-base', '--is-ancestor', ancestor, descendant], runGit);

    return true;
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return false;
    }

    throw error;
  }
};

// The commits that `head` holds and `base` lacks, the oldest first.
export const listCommits = (base: string, head: string, runGit: RunGit): string[] =>
  readGit(['rev-list', '--reverse', `${base}..${head}`], runGit)
    .split('\n')
    .filter((commit) => commit !== '');

// Every path that a commit adds, changes or removes. Without rename detection a rename is one path
// removed and one added, so both are listed. A merge commit is compared with each of its parents.
export const listTouchedPaths = (commit: string, runGit: RunGit): string[] =>
  readGit(
    [
      'diff-tree',
      '-r',
      '-m',
      '--root',
      '--no-renames',
      '--no-commit-id',
      '--name-only',
      '-z',
      commit,
    ],
    runGit,
  )
    .split('\0')
    .filter((path) => path !== '');

// The commit that a branch of a remote repository points at, read from the remote itself. git
// matches a pattern against the end of each ref name, so only the line of the full name counts.
export const readRemoteHead = (url: string, branch: string, runGit: RunGit): string | undefined => {
  const ref = `refs/heads/${branch}`;
  const output = runGit(['ls-remote', '--refs', url, ref]);

  const line = output
    .split('\n')
    .map((entry) => entry.split('\t'))
    .find(([, name]) => name === ref);

  return line?.[0];
};

const readUrlRules = (runGit: RunGit): string => {
  try {
    return runGit(['config', '-z', '--get-regexp', String.raw`^url\..*\.(push)?insteadof$`]);
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return '';
    }

    throw error;
  }
};

// The key of each `insteadOf` or `pushInsteadOf` rule that rewrites `url`. git rewrites a URL that
// starts with the value of a rule, and an empty value starts every URL. `-z` ends each rule with a
// NUL and puts a line feed between its key and its value.
export const findUrlRewrites = (url: string, runGit: RunGit): string[] =>
  readUrlRules(runGit)
    .split('\0')
    .filter((rule) => rule !== '')
    .map((rule) => {
      const split = rule.indexOf('\n');

      return split === -1
        ? { key: rule, prefix: '' }
        : { key: rule.slice(0, split), prefix: rule.slice(split + 1) };
    })
    .filter(({ prefix }) => url.startsWith(prefix))
    .map(({ key }) => key);
