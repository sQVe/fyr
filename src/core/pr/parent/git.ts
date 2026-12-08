import { exitedWithStatusOne } from '../../git.ts';
import type { RunGit } from '../../git.ts';
import type { Repository } from './reads.ts';

export type PushRemote =
  | { outcome: 'named'; name: string }
  | { outcome: 'unusable'; problem: string };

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

const readRemoteNames = (runGit: RunGit): string[] =>
  runGit(['remote'])
    .split('\n')
    .filter((name) => name !== '');

// Without a setting, Git pushes to origin, and else to the only remote.
const findDefaultRemote = (branch: string, names: string[]): PushRemote => {
  const [onlyName, otherName] = names;

  if (names.includes('origin')) {
    return { outcome: 'named', name: 'origin' };
  }

  if (onlyName !== undefined && otherName === undefined) {
    return { outcome: 'named', name: onlyName };
  }

  return {
    outcome: 'unusable',
    problem:
      `${branch} has no push remote, since no setting names one, and the repository has no ` +
      'origin and not exactly one remote',
  };
};

const readRemoteSetting = (branch: string, runGit: RunGit) => {
  const keys = [`branch.${branch}.pushRemote`, 'remote.pushDefault', `branch.${branch}.remote`];

  for (const key of keys) {
    const value = readConfig(key, runGit);

    if (value !== undefined) {
      return { key, value };
    }
  }

  return undefined;
};

// The order in which `git push` picks a remote for a branch. Git also takes a URL in place of a
// remote name, and a URL may hold a token, so the problem names only the setting.
export const findPushRemote = (branch: string, runGit: RunGit): PushRemote => {
  const names = readRemoteNames(runGit);
  const setting = readRemoteSetting(branch, runGit);

  if (setting === undefined) {
    return findDefaultRemote(branch, names);
  }

  if (!names.includes(setting.value)) {
    return {
      outcome: 'unusable',
      problem: `${branch} pushes to the URL in ${setting.key}, not to a named remote; set it to a remote name`,
    };
  }

  return { outcome: 'named', name: setting.value };
};

// Takes the host and the last two path parts of a URL that GitHub serves, after any user and before
// any port.
const urlPattern =
  /^(?:https|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/:]+)\/([^/]+?)(?:\.git)?\/*$/iu;

// Git reads `[user@]host:path` as SSH when no slash comes before the colon.
const scpPattern = /^(?:[^@/:]+@)?([^/:]+):([^/:]+)\/([^/]+?)(?:\.git)?\/*$/u;

// GitHub serves SSH over port 443 at this host.
const sshOverHttpsHost = 'ssh.github.com';

// Returns `host/owner/name` in lower case, as GitHub ignores case in each.
const readUrlAddress = (url: string): string | undefined => {
  const match = urlPattern.exec(url) ?? scpPattern.exec(url);

  if (match === null) {
    return undefined;
  }

  const host = String(match[1]).toLowerCase();
  const webHost = host === sshOverHttpsHost ? 'github.com' : host;

  return `${webHost}/${String(match[2])}/${String(match[3])}`.toLowerCase();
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
