import { describe, expect, test } from 'vitest';

import { makeRebase, twoLines } from '../../tests/rebaseRepository.ts';
import { storeFiles } from '../../tests/storeFiles.ts';
import type { RunGit } from '../core/git.ts';
import type { InstallPaths } from '../core/install/install.ts';
import type { RunGh } from '../core/pr/gh/gh.ts';
import { runCli } from './cli.ts';

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const unusedPaths: InstallPaths = {
  home: '/nonexistent/home',
  source: '/nonexistent/source',
  claudeHome: '/nonexistent/home/.claude',
  codexHome: '/nonexistent/home/.codex',
};

const refuseGh: RunGh = () => {
  throw new Error('this command must not run gh');
};

const refuseGit: RunGit = () => {
  throw new Error('this command must not run git');
};

const refuseWait = {
  sleep: () => {
    throw new Error('this command must not sleep');
  },
  now: () => {
    throw new Error('this command must not read the clock');
  },
  findStateFolder: () => {
    throw new Error('this command must not look for the state folder');
  },
  makeLogFolder: () => {
    throw new Error('this command must not make a folder for logs');
  },
  files: storeFiles,
};

const run = (cliArguments: string[], runGit = refuseGit): CliResult => {
  let stdout = '';
  let stderr = '';

  const exitCode = runCli(
    cliArguments,
    {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    unusedPaths,
    { ...refuseWait, runGh: refuseGh, runGit, ghRepository: undefined },
  );

  return { exitCode, stdout, stderr };
};

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr feedback <pr> --json',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes>]',
  '         exits 3 when the timeout passes first',
  '',
].join('\n');

describe('fyr pr rebased', () => {
  test('exits 0 for a base-only rebase, and prints full commit IDs for names it was given', () => {
    const { repository, oldBase } = makeRebase();
    const oldCommits = repository.runGit(['rev-list', '--reverse', `${oldBase}..layer`]);
    const newCommits = repository.runGit(['rev-list', '--reverse', 'main..rebased']);
    const [oldFirst, oldSecond] = oldCommits.trim().split('\n');
    const [newFirst, newSecond] = newCommits.trim().split('\n');

    const result = run(['pr', 'rebased', oldBase, 'layer', 'main', 'rebased'], repository.runGit);

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        `Commit: same ${String(oldFirst)} ${String(newFirst)}`,
        `Commit: same ${String(oldSecond)} ${String(newSecond)}`,
        'Rebase: base-only',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('exits 1 when a commit changed', () => {
    const { repository, oldBase, oldHead, newBase } = makeRebase();

    repository.runGit(['reset', '--quiet', '--hard', 'HEAD~1']);

    const newHead = repository.commit(
      'two.txt',
      ['edited\n', ...twoLines.slice(1)].join(''),
      'add two',
    );

    const result = run(['pr', 'rebased', oldBase, oldHead, newBase, newHead], repository.runGit);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/^Commit: changed .*\nRebase: changed\n$/mv);
    expect(result.stderr).toBe('');
  });

  test('exits 2 with the usage when it gets other than four commits', () => {
    const result = run(['pr', 'rebased', 'main', 'layer', 'main']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr rebased needs four commits\n${usage}`,
    });
  });

  test('exits 2 and names an argument that is no commit, before it compares anything', () => {
    const { repository, oldBase } = makeRebase();
    const calls: string[][] = [];

    const result = run(
      ['pr', 'rebased', oldBase, 'layer', 'no-such-branch', 'rebased'],
      (gitArguments) => {
        calls.push(gitArguments);

        return repository.runGit(gitArguments);
      },
    );

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: "fyr: pr rebased: 'no-such-branch' is not a commit\n",
    });

    const comparing = calls.filter(
      (gitArguments) => !['rev-parse', 'cat-file'].includes(String(gitArguments[0])),
    );

    expect(comparing).toEqual([]);
  });

  test('exits 2 and names the failure when git fails after the commits resolve', () => {
    const commit = 'e'.repeat(40);

    const result = run(['pr', 'rebased', 'a', 'b', 'c', 'd'], (gitArguments) => {
      if (gitArguments[0] === 'rev-parse') {
        return `${commit}\n`;
      }

      if (gitArguments[0] === 'cat-file') {
        return 'commit\n';
      }

      throw new Error('fatal: rev-list failed');
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr rebased stopped: fatal: rev-list failed\n',
    });
  });

  test('resolves a commit named by a message search', () => {
    const { repository, oldBase } = makeRebase();

    const result = run(
      ['pr', 'rebased', oldBase, 'layer', ':/^move main', 'rebased'],
      repository.runGit,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
  });

  test('resolves an annotated tag to the commit it names', () => {
    const { repository, oldBase } = makeRebase();

    repository.runGit(['tag', '--annotate', '--message=moved', 'moved', 'main']);

    const result = run(['pr', 'rebased', oldBase, 'layer', 'moved', 'rebased'], repository.runGit);

    expect(result.exitCode).toBe(0);
  });

  test('exits 2 for a revision that excludes a commit', () => {
    const { repository, oldBase } = makeRebase();

    const result = run(
      ['pr', 'rebased', `^${oldBase}`, 'layer', 'main', 'rebased'],
      repository.runGit,
    );

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr rebased: '^${oldBase}' is not a commit\n`,
    });
  });

  test('exits 2 for an object that is a tree', () => {
    const { repository, oldBase } = makeRebase();

    const result = run(
      ['pr', 'rebased', `${oldBase}^{tree}`, 'layer', 'main', 'rebased'],
      repository.runGit,
    );

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr rebased: '${oldBase}^{tree}' is not a commit\n`,
    });
  });

  test('exits 2 and names the cause when git cannot read the repository', () => {
    const result = run(['pr', 'rebased', 'a', 'b', 'c', 'd'], () => {
      throw new Error('fatal: not a git repository');
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr rebased stopped: fatal: not a git repository\n',
    });
  });

  test('exits 2 and names the cause when git fails to read a commit', () => {
    const result = run(['pr', 'rebased', 'a', 'b', 'c', 'd'], (gitArguments) => {
      if (gitArguments.includes('--quiet')) {
        return `${'e'.repeat(40)}\n`;
      }

      throw new Error('fatal: loose object 1234 is corrupt');
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr rebased stopped: fatal: loose object 1234 is corrupt\n',
    });
  });
});
