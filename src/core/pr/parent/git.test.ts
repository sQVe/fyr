import { describe, expect, test } from 'vitest';

import type { RunGit } from '../../git.ts';
import { CommandFailureError } from '../../process.ts';
import { checkPushRemote, readDigitBranches } from './git.ts';

const repository = { owner: 'sQVe', name: 'fyr' };

// Reads the key of `git config --get <key>`, or the remote of `git remote get-url --push <remote>`
// as `remote.<remote>.url`. Any other call is a mistake of the code under test.
const readGitKey = (gitArguments: string[]): string => {
  const [command, option, name, extra] = gitArguments;
  const isConfigRead = command === 'config' && option === '--get' && extra === undefined;
  const isUrlRead = command === 'remote' && option === 'get-url' && name === '--push';

  if (isConfigRead && name !== undefined) {
    return name;
  }

  if (isUrlRead && extra !== undefined) {
    return `remote.${extra}.url`;
  }

  throw new Error(`unexpected git call: ${gitArguments.join(' ')}`);
};

// Answers both reads from `config`. Git exits 1 for a key that is not set.
const fakeGit = (config: Record<string, string>): RunGit => {
  return (gitArguments) => {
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
const own = 'git@github.com:sQVe/fyr.git';

describe('checkPushRemote', () => {
  test('passes a branch that pushes to origin of this repository when nothing else is set', () => {
    const problem = checkPushRemote('feat/b', repository, fakeGit({ 'remote.origin.url': own }));

    expect(problem).toBeUndefined();
  });

  test.each([
    'https://github.com/sQVe/fyr',
    'https://github.com/sqve/FYR.git',
    'ssh://git@github.com/sQVe/fyr.git/',
  ])('reads %s as this repository', (url) => {
    const problem = checkPushRemote('feat/b', repository, fakeGit({ 'remote.origin.url': url }));

    expect(problem).toBeUndefined();
  });

  test('stops when the push remote of the branch is a fork', () => {
    const runGit = fakeGit({
      'branch.feat/b.pushRemote': 'mine',
      'remote.pushDefault': 'origin',
      'branch.feat/b.remote': 'origin',
      'remote.origin.url': own,
      'remote.mine.url': fork,
    });

    expect(checkPushRemote('feat/b', repository, runGit)).toBe(
      "feat/b pushes to the remote 'mine', which is not sQVe/fyr; " +
        'GitHub stacks only branches of the same repository',
    );
  });

  test('never prints the push URL, which may hold a token', () => {
    const url = 'https://x-access-token:secret@github.com/someone/fyr.git';
    const problem = checkPushRemote('feat/b', repository, fakeGit({ 'remote.origin.url': url }));

    expect(problem).toBe(
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; " +
        'GitHub stacks only branches of the same repository',
    );
  });

  test('takes remote.pushDefault before the remote of the branch', () => {
    const runGit = fakeGit({
      'remote.pushDefault': 'mine',
      'branch.feat/b.remote': 'origin',
      'remote.origin.url': own,
      'remote.mine.url': fork,
    });

    expect(checkPushRemote('feat/b', repository, runGit)).toContain("the remote 'mine'");
  });

  test('takes the remote of the branch before origin', () => {
    const runGit = fakeGit({
      'branch.feat/b.remote': 'mine',
      'remote.origin.url': own,
      'remote.mine.url': fork,
    });

    expect(checkPushRemote('feat/b', repository, runGit)).toContain("the remote 'mine'");
  });

  test.each([
    ['git@github.com:sQVe/other.git', 'another name'],
    ['git@github.com:other/fyr.git', 'another owner'],
    ['fyr', 'no owner'],
  ])('stops when the push URL %s has %s', (url) => {
    const problem = checkPushRemote('feat/b', repository, fakeGit({ 'remote.origin.url': url }));

    expect(problem).toBe(
      "feat/b pushes to the remote 'origin', which is not sQVe/fyr; GitHub stacks only " +
        'branches of the same repository',
    );
  });

  test('throws when git config fails for another reason than a missing key', () => {
    expect(() => checkPushRemote('feat/b', repository, brokenGit)).toThrow('bad config line 1');
  });

  test('stops when the push remote does not exist', () => {
    expect(checkPushRemote('feat/b', repository, fakeGit({}))).toBe(
      "feat/b pushes to the remote 'origin', which does not exist",
    );
  });
});

describe('readDigitBranches', () => {
  test('returns the local branches named only with digits', () => {
    const calls: string[][] = [];

    const branches = readDigitBranches((gitArguments) => {
      calls.push(gitArguments);

      return 'main\n46\nfeat/12\n12a\n0\n';
    });

    expect(branches).toEqual(['46', '0']);
    expect(calls).toEqual([['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']]);
  });
});
