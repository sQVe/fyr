import { Effect } from 'effect';

import { catchStatusOne, Git } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import type { BranchRepository } from '../gh/gh.ts';

export type PushRemote =
  | { outcome: 'named'; name: string }
  | { outcome: 'unusable'; problem: string };

export interface ParsedPushUrls {
  // The raw URL strings that `git remote get-url --push --all` returned, or `undefined` when the
  // remote does not exist.
  raw: string[] | undefined;
  // Each push URL parsed once, keeping `undefined` for URLs that name no GitHub repository.
  repositories: (BranchRepository | undefined)[];
}

// Git exits 1 for a key that is not set.
const readConfig = Effect.fn('readConfig')(function* (
  key: string,
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  const git = yield* Git;
  const output = yield* catchStatusOne(git.run(['config', '--get', key]));

  return output?.trim();
});

const readRemoteNames: Effect.Effect<string[], GitCommandError, Git> = Effect.gen(function* () {
  const git = yield* Git;
  const output = yield* git.run(['remote']);

  return output.split('\n').filter((name) => name !== '');
});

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

const readRemoteSetting = Effect.fn('readRemoteSetting')(function* (
  branch: string,
): Effect.fn.Return<{ key: string; value: string } | undefined, GitCommandError, Git> {
  const keys = [`branch.${branch}.pushRemote`, 'remote.pushDefault', `branch.${branch}.remote`];

  for (const key of keys) {
    const value = yield* readConfig(key);

    if (value !== undefined) {
      return { key, value };
    }
  }

  return undefined;
});

// The order in which `git push` picks a remote for a branch. Git also takes a URL in place of a
// remote name, and a URL may hold a token, so the problem names only the setting.
export const findPushRemote = Effect.fn('findPushRemote')(function* (
  branch: string,
): Effect.fn.Return<PushRemote, GitCommandError, Git> {
  const names = yield* readRemoteNames;
  const setting = yield* readRemoteSetting(branch);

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
});

// Takes the host and the last two path parts of a URL that GitHub serves, after any user and before
// any port.
const urlPattern =
  /^(?:https|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/:]+)\/([^/]+?)(?:\.git)?\/*$/iu;

// Git reads `[user@]host:path` as SSH when no slash comes before the colon.
const scpPattern = /^(?:[^@/:]+@)?([^/:]+):([^/:]+)\/([^/]+?)(?:\.git)?\/*$/u;

// GitHub serves SSH over port 443 at this host.
const sshOverHttpsHost = 'ssh.github.com';

const readUrlRepository = (url: string): BranchRepository | undefined => {
  const match = urlPattern.exec(url) ?? scpPattern.exec(url);

  if (match === null) {
    return undefined;
  }

  const host = String(match[1]).toLowerCase();

  return {
    host: host === sshOverHttpsHost ? 'github.com' : host,
    owner: String(match[2]),
    name: String(match[3]),
  };
};

// Returns `host/owner/name` in lower case, as GitHub ignores case in each.
export const describeAddress = ({ host, owner, name }: BranchRepository): string =>
  `${host}/${owner}/${name}`.toLowerCase();

const namesOneRepository = (
  repositories: readonly (BranchRepository | undefined)[],
  address: string,
): boolean =>
  repositories.every(
    (repository) => repository !== undefined && describeAddress(repository) === address,
  );

export const parsePushUrls = (urls: string[] | undefined): ParsedPushUrls => ({
  raw: urls,
  repositories: (urls ?? []).map(readUrlRepository),
});

// The owner that `gh pr create --head <owner>:<branch>` needs, when every push URL names one
// repository on the host of this repository.
export const findParsedPushOwner = (parsed: ParsedPushUrls, host: string): string | undefined => {
  const [first] = parsed.repositories;

  if (first === undefined || first.host !== host.toLowerCase()) {
    return undefined;
  }

  return namesOneRepository(parsed.repositories, describeAddress(first)) ? first.owner : undefined;
};

// Git pushes to every push URL of a remote. None means the remote does not exist.
export const readPushUrls = Effect.fn('readPushUrls')(function* (
  remote: string,
): Effect.fn.Return<string[] | undefined, GitCommandError, Git> {
  if ((yield* readConfig(`remote.${remote}.url`)) === undefined) {
    return undefined;
  }

  const git = yield* Git;
  const output = yield* git.run(['remote', 'get-url', '--push', '--all', remote]);

  return output.split('\n').filter((url) => url !== '');
});

// The remotes whose fetch URL names the repository at `repositoryUrl`.
export const findFetchRemotes = Effect.fn('findFetchRemotes')(function* (
  repositoryUrl: string,
): Effect.fn.Return<string[], GitCommandError, Git> {
  const git = yield* Git;
  const repository = readUrlRepository(repositoryUrl);
  const remotes: string[] = [];

  if (repository === undefined) {
    return remotes;
  }

  for (const name of yield* readRemoteNames) {
    if ((yield* readConfig(`remote.${name}.url`)) === undefined) {
      continue;
    }

    const url = yield* git.run(['remote', 'get-url', name]);

    if (namesOneRepository([readUrlRepository(url.trimEnd())], describeAddress(repository))) {
      remotes.push(name);
    }
  }

  return remotes;
});

// The repositories that push URLs name, as `host/owner/name` in lower case. A URL that names no
// repository adds none.
export const readParsedPushAddresses = (parsed: ParsedPushUrls): string[] =>
  parsed.repositories.flatMap((repository) =>
    repository === undefined ? [] : [describeAddress(repository)],
  );

// A fork's branch cannot join this repository's stack, and the pull request would open before the
// link fails.
export const checkParsedPushRemote = (
  branch: string,
  remote: string,
  parsed: ParsedPushUrls,
  repository: BranchRepository,
): string | undefined => {
  if (parsed.raw === undefined) {
    return `${branch} pushes to the remote '${remote}', which does not exist`;
  }

  if (namesOneRepository(parsed.repositories, describeAddress(repository))) {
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
export const readDigitBranches: Effect.Effect<string[], GitCommandError, Git> = Effect.gen(
  function* () {
    const git = yield* Git;
    const output = yield* git.run(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']);

    return output.split('\n').filter((name) => digitsPattern.test(name));
  },
);
