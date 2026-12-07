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
export const findPushRemote = (branch: string, runGit: RunGit): string =>
  readConfig(`branch.${branch}.pushRemote`, runGit) ??
  readConfig('remote.pushDefault', runGit) ??
  readConfig(`branch.${branch}.remote`, runGit) ??
  'origin';

// Takes the last two path parts of an HTTPS, SSH or scp-like URL.
const urlRepositoryPattern = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/*$/u;

// Returns `owner/name` in lower case, as GitHub ignores case in both.
const readRepositoryName = (url: string): string | undefined => {
  const match = urlRepositoryPattern.exec(url);

  return match === null ? undefined : `${String(match[1])}/${String(match[2])}`.toLowerCase();
};

const isSameRepository = (url: string, repository: Repository): boolean =>
  readRepositoryName(url) === `${repository.owner}/${repository.name}`.toLowerCase();

const readPushUrl = (remote: string, runGit: RunGit): string | undefined => {
  if (readConfig(`remote.${remote}.url`, runGit) === undefined) {
    return undefined;
  }

  return runGit(['remote', 'get-url', '--push', remote]).trim();
};

// The repository the remote pushes to, as `owner/name` in lower case, or none for a remote that does
// not exist or a URL that names no repository.
export const readPushRepositories = (remote: string, runGit: RunGit): string[] => {
  const url = readPushUrl(remote, runGit);
  const name = url === undefined ? undefined : readRepositoryName(url);

  return name === undefined ? [] : [name];
};

// A fork's branch cannot join this repository's stack, and the pull request would open before the
// link fails.
export const checkPushRemote = (
  branch: string,
  remote: string,
  repository: Repository,
  runGit: RunGit,
): string | undefined => {
  const url = readPushUrl(remote, runGit);

  if (url === undefined) {
    return `${branch} pushes to the remote '${remote}', which does not exist`;
  }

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
