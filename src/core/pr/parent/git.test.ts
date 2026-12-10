import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGit } from '../../../../tests/gitService.ts';
import type { RunGit } from '../../git.ts';
import { CommandFailureError } from '../../process.ts';
import {
  checkParsedPushRemote,
  findParsedPushOwner,
  findPushRemote,
  parsePushUrls,
  readDigitBranches,
  readParsedPushAddresses,
  readPushUrls,
} from './git.ts';

const repository = { host: 'github.com', owner: 'sQVe', name: 'fyr' };

const runFindPushRemote = (branch: string, runGit: RunGit) => {
  const effect = findPushRemote(branch).pipe(withGit(runGit));

  return Effect.runSync(effect);
};

const runCheckPushRemote = (branch: string, remote: string, runGit: RunGit) => {
  const readUrls = readPushUrls(remote).pipe(withGit(runGit));
  const urls = Effect.runSync(readUrls);

  return checkParsedPushRemote(branch, remote, parsePushUrls(urls), repository);
};

const runReadPushUrls = (remote: string, runGit: RunGit) => {
  const effect = readPushUrls(remote).pipe(withGit(runGit));

  return Effect.runSync(effect);
};

const runReadDigitBranches = (runGit: RunGit) => {
  const effect = readDigitBranches.pipe(withGit(runGit));

  return Effect.runSync(effect);
};

// Reads the key of `git config --get <key>`, or the remote of `git remote get-url --push --all <remote>`
// as `remote.<remote>.url`. Any other call is a mistake of the code under test.
const readGitKey = (gitArguments: string[]): string => {
  const [command, option, name, extra] = gitArguments;
  const isConfigRead = command === 'config' && option === '--get' && extra === undefined;
  const isUrlRead = command === 'remote' && option === 'get-url' && name === '--push';
  const remote = gitArguments[4];

  if (isConfigRead && name !== undefined) {
    return name;
  }

  if (isUrlRead && extra === '--all' && remote !== undefined) {
    return `remote.${remote}.url`;
  }

  throw new Error(`unexpected git call: ${gitArguments.join(' ')}`);
};

const remoteUrlPattern = /^remote\.(.+)\.url$/u;

// Answers each read from `config`, where a remote's URL may hold several lines, and lists the remotes
// that have a URL there. Git exits 1 for a key that is not set.
const fakeGit = (config: Record<string, string>): RunGit => {
  return (gitArguments) => {
    if (gitArguments.join(' ') === 'remote') {
      return Object.keys(config)
        .flatMap((key) => remoteUrlPattern.exec(key)?.[1] ?? [])
        .map((name) => `${name}\n`)
        .join('');
    }

    const value = config[readGitKey(gitArguments)];

    if (value === undefined) {
      throw new CommandFailureError(`git ${gitArguments.join(' ')} failed`, 1);
    }

    return `${value}\n`;
  };
};

const brokenGit: RunGit = () => {
  throw new CommandFailureError('fatal: bad config line 1', 128);
};

const fork = 'git@github.com:someone/fyr.git';

const checkOrigin = (url: string) =>
  runCheckPushRemote('feat/b', 'origin', fakeGit({ 'remote.origin.url': url }));

describe('findPushRemote', () => {
  const origin = { 'remote.origin.url': 'git@github.com:sQVe/fyr.git' };
  const mine = { 'remote.mine.url': 'git@github.com:me/fyr.git' };
  const other = { 'remote.other.url': 'git@github.com:other/fyr.git' };

  test('takes origin when no setting names a remote and origin exists', () => {
    expect(runFindPushRemote('feat/b', fakeGit({ ...mine, ...origin }))).toEqual({
      outcome: 'named',
      name: 'origin',
    });
  });

  test('takes the sole remote when no setting names a remote and origin does not exist', () => {
    expect(runFindPushRemote('feat/b', fakeGit(mine))).toEqual({ outcome: 'named', name: 'mine' });
  });

  test.each<[string, Record<string, string>]>([
    ['no remote', {}],
    ['two remotes and no origin', { ...mine, ...other }],
  ])(
    'reports a problem when no setting names a remote and the repository has %s',
    (_name, config) => {
      expect(runFindPushRemote('feat/b', fakeGit(config))).toEqual({
        outcome: 'unusable',
        problem:
          'feat/b has no push remote, since no setting names one, and the repository has no ' +
          'origin and not exactly one remote',
      });
    },
  );

  test('takes the push remote of the branch first', () => {
    const runGit = fakeGit({
      ...origin,
      ...mine,
      'branch.feat/b.pushRemote': 'mine',
      'remote.pushDefault': 'origin',
      'branch.feat/b.remote': 'origin',
    });

    expect(runFindPushRemote('feat/b', runGit)).toEqual({ outcome: 'named', name: 'mine' });
  });

  test('takes remote.pushDefault before the remote of the branch', () => {
    const runGit = fakeGit({
      ...origin,
      ...mine,
      'remote.pushDefault': 'mine',
      'branch.feat/b.remote': 'origin',
    });

    expect(runFindPushRemote('feat/b', runGit)).toEqual({ outcome: 'named', name: 'mine' });
  });

  test('takes the remote of the branch before origin', () => {
    const runGit = fakeGit({ ...origin, ...mine, 'branch.feat/b.remote': 'mine' });

    expect(runFindPushRemote('feat/b', runGit)).toEqual({ outcome: 'named', name: 'mine' });
  });

  test.each(['branch.feat/b.pushRemote', 'remote.pushDefault', 'branch.feat/b.remote'])(
    'reports a problem that names %s, never its value, when it holds a URL',
    (key) => {
      const runGit = fakeGit({ ...origin, [key]: 'https://x-access-token:secret@github.com/a/b' });

      expect(runFindPushRemote('feat/b', runGit)).toEqual({
        outcome: 'unusable',
        problem: `feat/b pushes to the URL in ${key}, not to a named remote; set it to a remote name`,
      });
    },
  );

  test('throws when git config fails for another reason than a missing key', () => {
    const read = findPushRemote('feat/b').pipe(withGit(brokenGit));
    const failure = Effect.runSync(Effect.flip(read));

    expect(failure.message).toContain('bad config line 1');
  });
});

describe('checkPushRemote', () => {
  test.each([
    'git@github.com:sQVe/fyr.git',
    'https://github.com/sQVe/fyr',
    'https://github.com/sqve/FYR.git',
    'ssh://git@github.com/sQVe/fyr.git/',
    'ssh://git@github.com:22/sQVe/fyr.git',
    'https://GitHub.com/sQVe/fyr.git',
    'git://github.com/sQVe/fyr.git',
    'github.com:sQVe/fyr.git',
    'ssh://git@ssh.github.com:443/sQVe/fyr.git',
    'git@ssh.github.com:sQVe/fyr.git',
  ])('reads %s as this repository', (url) => {
    expect(checkOrigin(url)).toBeUndefined();
  });

  test('stops when the remote is a fork, and names the remote', () => {
    const runGit = fakeGit({ 'remote.mine.url': fork });

    expect(runCheckPushRemote('feat/b', 'mine', runGit)).toBe(
      "feat/b pushes to the remote 'mine', which is not sQVe/fyr; " +
        'GitHub stacks only branches of the same repository',
    );
  });

  test('never prints the push URL, which may hold a token', () => {
    const problem = checkOrigin('https://x-access-token:secret@github.com/someone/fyr.git');

    expect(problem).toBe(
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; " +
        'GitHub stacks only branches of the same repository',
    );
  });

  test.each([
    ['git@github.com:sQVe/other.git', 'another name'],
    ['git@github.com:other/fyr.git', 'another owner'],
    ['fyr', 'no owner'],
    ['git@gitlab.com:sQVe/fyr.git', 'another host'],
    ['https://ghe.example.com/sQVe/fyr', 'another host'],
    ['/srv/git/sQVe/fyr.git', 'no host'],
    ['file://github.com/sQVe/fyr.git', 'a file scheme'],
    ['github.com/sQVe/fyr.git', 'a local path'],
    ['ftp://github.com/sQVe/fyr.git', 'another scheme'],
    ['http://github.com/sQVe/fyr.git', 'no TLS'],
  ])('stops when the push URL %s has %s', (url) => {
    expect(checkOrigin(url)).toBe(
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; GitHub stacks only " +
        'branches of the same repository',
    );
  });

  test('stops when any push URL of the remote is not this repository', () => {
    const urls = 'git@github.com:sQVe/fyr.git\ngit@github.com:someone/fyr.git';

    expect(checkOrigin(urls)).toBe(
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; GitHub stacks only " +
        'branches of the same repository',
    );
  });

  test('stops when the push remote does not exist', () => {
    expect(runCheckPushRemote('feat/b', 'origin', fakeGit({}))).toBe(
      "feat/b pushes to the remote 'origin', which does not exist",
    );
  });
});

describe('readPushUrls', () => {
  test('returns each push URL of the remote', () => {
    const runGit = fakeGit({
      'remote.origin.url': 'git@github.com:sQVe/fyr.git\n/srv/git/fyr.git',
    });

    expect(runReadPushUrls('origin', runGit)).toEqual([
      'git@github.com:sQVe/fyr.git',
      '/srv/git/fyr.git',
    ]);
  });

  test('returns none for a remote that does not exist', () => {
    expect(runReadPushUrls('origin', fakeGit({}))).toBeUndefined();
  });
});

describe('readParsedPushAddresses', () => {
  test('returns the host, owner and name of each push URL that names a repository', () => {
    const urls = ['git@github.com:sQVe/fyr.git', '/srv/git/fyr.git', 'https://github.com/Me/fyr'];

    expect(readParsedPushAddresses(parsePushUrls(urls))).toEqual([
      'github.com/sqve/fyr',
      'github.com/me/fyr',
    ]);
  });
});

describe('findParsedPushOwner', () => {
  test('returns the owner, in its case, when every push URL names one repository on the host', () => {
    const urls = ['git@github.com:Me/fyr.git', 'https://github.com/me/FYR'];

    expect(findParsedPushOwner(parsePushUrls(urls), 'github.com')).toBe('Me');
  });

  test.each<[string, string[]]>([
    ['no push URL', []],
    ['a URL that names no repository', ['/srv/git/fyr.git']],
    ['two repositories', ['git@github.com:me/fyr.git', 'git@github.com:other/fyr.git']],
    ['another host', ['git@gitlab.com:me/fyr.git']],
  ])('returns none for %s', (_name, urls) => {
    expect(findParsedPushOwner(parsePushUrls(urls), 'github.com')).toBeUndefined();
  });
});

describe('readDigitBranches', () => {
  test('returns the local branches named only with digits', () => {
    const calls: string[][] = [];

    const branches = runReadDigitBranches((gitArguments) => {
      calls.push(gitArguments);

      return 'main\n46\nfeat/12\n12a\n0\n';
    });

    expect(branches).toEqual(['46', '0']);
    expect(calls).toEqual([['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']]);
  });
});
