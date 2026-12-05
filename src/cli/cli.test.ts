import { chmodSync, lstatSync, mkdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  head,
  makeBranchResponse,
  makePullRequestResponse,
} from '../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import type { InstallPaths } from '../core/install/install.ts';
import type { RunGh } from '../core/pr/gh.ts';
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

const run = (cliArguments: string[], paths = unusedPaths, runGh = refuseGh): CliResult => {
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
    paths,
    runGh,
  );

  return { exitCode, stdout, stderr };
};

const isRoot = process.getuid?.() === 0;

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check]',
  '       fyr pr status [<pr>]',
  '',
].join('\n');

describe('runCli', () => {
  test('prints the usage for --help', () => {
    const result = run(['--help']);

    expect(result).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('prints the usage when no command is given', () => {
    const result = run([]);

    expect(result).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('rejects an unknown command with its name and the usage on stderr', () => {
    const result = run(['deploy']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown command 'deploy'\n${usage}`,
    });
  });
});

const makeInstallPaths = (): InstallPaths => {
  const source = makeTemporaryFolder('fyr-cli-source-');
  const home = makeTemporaryFolder('fyr-cli-home-');

  mkdirSync(join(source, 'skills/tdd'), { recursive: true });
  mkdirSync(join(source, 'rules'));
  writeFileSync(join(source, 'rules/writing.md'), '# Writing\n');
  mkdirSync(join(home, '.claude'));

  return { home, source, claudeHome: join(home, '.claude'), codexHome: join(home, '.codex') };
};

describe('fyr install', () => {
  test('makes the links, prints each change and exits 0', () => {
    const paths = makeInstallPaths();

    const result = run(['install'], paths);

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        `Source: ${paths.source}`,
        'Skip Codex: ~/.codex does not exist',
        'Skip Pi: ~/.pi/agent does not exist',
        `link ~/.claude/skills/tdd to ${join(paths.source, 'skills/tdd')}`,
        `link ~/.claude/rules/writing.md to ${join(paths.source, 'rules/writing.md')}`,
        `link ~/.local/bin/fyr to ${join(paths.source, 'src/cli.ts')}`,
        'Made 3 changes.',
        '',
      ].join('\n'),
      stderr: '',
    });

    expect(readlinkSync(join(paths.home, '.claude/skills/tdd'))).toBe(
      join(paths.source, 'skills/tdd'),
    );

    expect(readlinkSync(join(paths.home, '.local/bin/fyr'))).toBe(join(paths.source, 'src/cli.ts'));
  });

  test('says so when everything is already installed', () => {
    const paths = makeInstallPaths();
    run(['install'], paths);

    const result = run(['install'], paths);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/\nNothing to change\.\n$/);
  });

  test('prints the plan for --dry-run and writes nothing', () => {
    const paths = makeInstallPaths();

    const result = run(['install', '--dry-run'], paths);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('link ~/.claude/skills/tdd to ');
    expect(result.stdout).toMatch(/\nDry run: wrote nothing\.\n$/);
    expect(() => lstatSync(join(paths.home, '.claude/skills/tdd'))).toThrow(/ENOENT/);
  });

  test('fails --check while a change is pending and writes nothing', () => {
    const paths = makeInstallPaths();

    const result = run(['install', '--check'], paths);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('fyr: the install is out of date; run `fyr install`\n');
    expect(() => lstatSync(join(paths.home, '.claude/skills/tdd'))).toThrow(/ENOENT/);
  });

  test('passes --check once everything is installed', () => {
    const paths = makeInstallPaths();
    run(['install'], paths);

    const result = run(['install', '--check'], paths);

    expect(result).toMatchObject({ exitCode: 0, stderr: '' });
  });

  test('refuses to write anything while a conflict exists', () => {
    const paths = makeInstallPaths();
    mkdirSync(join(paths.home, '.claude/skills/tdd'), { recursive: true });

    const result = run(['install'], paths);

    expect(result.exitCode).toBe(1);

    expect(result.stdout).toContain(
      'conflict ~/.claude/skills/tdd: a folder that fyr does not own',
    );

    expect(result.stderr).toBe(
      'fyr: install wrote nothing; move or remove each conflict, then run it again\n',
    );

    expect(() => lstatSync(join(paths.home, '.claude/rules/writing.md'))).toThrow(/ENOENT/);
  });

  test('prints the usage for install --help', () => {
    expect(run(['install', '--help'])).toEqual({ exitCode: 0, stdout: usage, stderr: '' });
  });

  test('rejects a second option with the usage', () => {
    const result = run(['install', '--check', '--dry-run']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown option '--dry-run' for install\n${usage}`,
    });
  });

  test.skipIf(isRoot)('reports a failed write as an error and exits 1', () => {
    const paths = makeInstallPaths();
    chmodSync(join(paths.home, '.claude'), 0o500);

    const result = run(['install'], paths);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/^fyr: install stopped: EACCES/);
  });

  test.skipIf(isRoot)('reports a failed plan as an error and exits 1', () => {
    const paths = makeInstallPaths();
    chmodSync(join(paths.home, '.claude'), 0o000);

    const result = run(['install', '--dry-run'], paths);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/^fyr: install stopped: EACCES/);
  });

  test('rejects an unknown option with the usage', () => {
    const result = run(['install', '--force']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown option '--force' for install\n${usage}`,
    });
  });
});

describe('fyr pr status', () => {
  test('prints the status of the pull request and exits 0 when it is ready', () => {
    const ghCalls: string[][] = [];

    const result = run(['pr', 'status', '30'], unusedPaths, (ghArguments) => {
      ghCalls.push(ghArguments);

      return makePullRequestResponse();
    });

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        `Head: ${head}`,
        'Draft: no',
        'Checks: required',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
        '',
      ].join('\n'),
      stderr: '',
    });

    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual(['number=30']);
  });

  test.each(['2147483648', '99999999999999999999'])(
    "rejects '%s' as above the largest pull request number without running gh",
    (argument) => {
      const result = run(['pr', 'status', argument]);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: '${argument}' is above the largest pull request number, 2147483647\n${usage}`,
      });
    },
  );

  test('accepts the largest number GraphQL can hold', () => {
    const ghCalls: string[][] = [];

    run(['pr', 'status', '2147483647'], unusedPaths, (ghArguments) => {
      ghCalls.push(ghArguments);

      return makePullRequestResponse();
    });

    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual(['number=2147483647']);
  });

  test('prints the status and exits 1 when the pull request is not ready', () => {
    const result = run(['pr', 'status', '30'], unusedPaths, () =>
      makePullRequestResponse({ mergeStateStatus: 'BEHIND' }),
    );

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 1,
      stderr: '',
    });

    expect(result.stdout).toMatch(
      /\nMerge state: BEHIND\nMergeable: MERGEABLE\nReady: not ready: merge state is BEHIND\n$/u,
    );
  });

  test('reports a gh failure with its message and exits 2', () => {
    const result = run(['pr', 'status', '9999'], unusedPaths, () => {
      throw new Error('gh: Could not resolve to a PullRequest with the number of 9999.');
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: gh: Could not resolve to a PullRequest with the number of 9999.\n',
    });
  });

  test('reports a response it cannot read and exits 2', () => {
    const result = run(['pr', 'status', '30'], unusedPaths, () => 'Not Found');

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr status stopped: gh returned output that is not JSON\n',
    });
  });

  test.each(['abc', '0', '-1', '1.5', '30abc', '#30', ''])(
    "rejects '%s' as a pull request number without running gh",
    (argument) => {
      const result = run(['pr', 'status', argument]);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: '${argument}' is not a pull request number\n${usage}`,
      });
    },
  );

  test('reads the pull request of the current branch when no number is given', () => {
    const ghCalls: string[][] = [];

    const result = run(['pr', 'status'], unusedPaths, (ghArguments) => {
      ghCalls.push(ghArguments);

      return ghCalls.length === 1 ? makeBranchResponse([31]) : makePullRequestResponse();
    });

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: '',
    });

    expect(result.stdout).toMatch(/\nReady: ready\n$/u);
    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual(['branch={branch}', 'number=31']);
  });

  test('exits 2 when the current branch has no open pull request', () => {
    const result = run(['pr', 'status'], unusedPaths, () => makeBranchResponse([]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: no open pull request from this repository has the current ' +
        'branch as its head; pass a pull request number\n',
    });
  });

  test('exits 2 when several open pull requests have the current branch as their head', () => {
    const result = run(['pr', 'status'], unusedPaths, () => makeBranchResponse([12, 15]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: the open pull requests #12 and #15 both have the current ' +
        'branch as their head; pass a pull request number\n',
    });
  });

  test('rejects a second argument', () => {
    const result = run(['pr', 'status', '30', '31']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unexpected argument '31' for pr status\n${usage}`,
    });
  });

  test('rejects pr without a command', () => {
    const result = run(['pr']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr needs a command\n${usage}`,
    });
  });

  test('rejects an unknown pr command', () => {
    const result = run(['pr', 'merge', '30']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unknown pr command 'merge'\n${usage}`,
    });
  });
});
