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

// Takes the host and the last two path parts of an HTTPS, SSH or scp-like URL, after any user and
// before any port.
const urlAddressPattern =
  /^(?:[a-z][\w+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/*$/iu;

// Returns `host/owner/name` in lower case, as GitHub ignores case in each.
const readUrlAddress = (url: string): string | undefined => {
  const match = urlAddressPattern.exec(url);

  if (match === null) {
    return undefined;
  }

  return `${String(match[1])}/${String(match[2])}/${String(match[3])}`.toLowerCase();
};

export const describeAddress = ({ host, owner, name }: Repository): string =>
  `${host}/${owner}/${name}`.toLowerCase();

// Git pushes to every push URL of a remote. None means the remote does not exist.
const readPushUrls = (remote: string, runGit: RunGit): string[] | undefined => {
  if (readConfig(`remote.${remote}.url`, runGit) === undefined) {
    return undefined;
  }

  return runGit(['remote', 'get-url', '--push', '--all', remote])
    .split('\n')
    .map((url) => url.trim())
    .filter((url) => url !== '');
};

// The repositories the remote pushes to, as `host/owner/name` in lower case. A remote that does not
// exist or a URL that names no repository adds none.
export const readPushAddresses = (remote: string, runGit: RunGit): string[] =>
  (readPushUrls(remote, runGit) ?? []).flatMap((url) => readUrlAddress(url) ?? []);

// A fork's branch cannot join this repository's stack, and the pull request would open before the
// link fails.
export const checkPushRemote = (
  branch: string,
  remote: string,
  repository: Repository,
  runGit: RunGit,
): string | undefined => {
  const urls = readPushUrls(remote, runGit);

  if (urls === undefined) {
    return `${branch} pushes to the remote '${remote}', which does not exist`;
  }

  const address = describeAddress(repository);

  if (urls.every((url) => readUrlAddress(url) === address)) {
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
