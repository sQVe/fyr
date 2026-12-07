import { exitedWithStatusOne } from '../../git.ts';
import type { RunGit } from '../../git.ts';
import type { Repository } from './reads.ts';

// Git exits 1 for a key that is not set.
const readConfig = (key: string, runGit: RunGit): string | undefined => {
  try {
    return runGit(['config', '--get', key]).trim();
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return undefined;
    }

    throw error;
  }
};

// The order in which `git push` picks a remote for a branch.
const findPushRemote = (branch: string, runGit: RunGit): string =>
  readConfig(`branch.${branch}.pushRemote`, runGit) ??
  readConfig('remote.pushDefault', runGit) ??
  readConfig(`branch.${branch}.remote`, runGit) ??
  'origin';

// Takes the last two path parts of an HTTPS, SSH or scp-like URL.
const urlRepositoryPattern = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/*$/u;

const isSameRepository = (url: string, repository: Repository): boolean => {
  const match = urlRepositoryPattern.exec(url);

  if (match === null) {
    return false;
  }

  const found = `${String(match[1])}/${String(match[2])}`;

  return found.toLowerCase() === `${repository.owner}/${repository.name}`.toLowerCase();
};

// A fork's branch cannot join this repository's stack, and the pull request would open before the
// link fails.
export const checkPushRemote = (
  branch: string,
  repository: Repository,
  runGit: RunGit,
): string | undefined => {
  const remote = findPushRemote(branch, runGit);

  if (readConfig(`remote.${remote}.url`, runGit) === undefined) {
    return `${branch} pushes to the remote '${remote}', which does not exist`;
  }

  const url = runGit(['remote', 'get-url', '--push', remote]).trim();

  if (isSameRepository(url, repository)) {
    return undefined;
  }

  const name = `${repository.owner}/${repository.name}`;

  // A push URL may hold a token, so the problem names only the remote.
  return (
    `${branch} pushes to the remote '${remote}', which is not ${name}; ` +
    'GitHub stacks only branches of the same repository'
  );
};

const digitsPattern = /^\d+$/u;

// `gh stack link` reads an argument that names a local branch as that branch, and pushes it.
export const readDigitBranches = (runGit: RunGit): string[] =>
  runGit(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'])
    .split('\n')
    .filter((name) => digitsPattern.test(name));
