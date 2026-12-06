import { chmodSync, lstatSync, mkdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  comment,
  head,
  isRepositoryLookup,
  makeBranchResponse,
  makePullRequestResponse,
  makeRepositoryResponse,
  pullRequestId,
  pullRequestUrl,
} from '../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import type { RunGit } from '../core/git.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { GhExitError } from '../core/pr/gh/gh.ts';
import type { RunGh } from '../core/pr/gh/gh.ts';
import type { WaitEffects } from '../core/pr/wait/wait.ts';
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

const refuseGit: RunGit = () => {
  throw new Error('this command must not run git');
};

const refuseGh: RunGh = () => {
  throw new Error('this command must not run gh');
};

const refuseLogFolder = (): string => {
  throw new Error('this command must not make a folder for logs');
};

const refuseWait: Omit<WaitEffects, 'runGh'> = {
  sleep: () => {
    throw new Error('this command must not sleep');
  },
  now: () => {
    throw new Error('this command must not read the clock');
  },
  findStateFolder: () => {
    throw new Error('this command must not look for the state folder');
  },
  files: storeFiles,
};

const runWith = (cliArguments: string[], paths: InstallPaths, effects: WaitEffects): CliResult => {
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
    { ...effects, runGit: refuseGit, ghRepository: undefined, makeLogFolder: refuseLogFolder },
  );

  return { exitCode, stdout, stderr };
};

const run = (cliArguments: string[], paths = unusedPaths, runGh = refuseGh): CliResult =>
  runWith(cliArguments, paths, { ...refuseWait, runGh });

const isRoot = process.getuid?.() === 0;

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

  test('exits 2 for a merged pull request whose base branch is gone', () => {
    const result = run(['pr', 'status', '30'], unusedPaths, () =>
      makePullRequestResponse({ state: 'MERGED', baseRef: null }),
    );

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: the base branch no longer exists, so its required checks are ' +
        'unknown\n',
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

// Runs `fyr pr wait` with a gh that names the repository and listens for the whole timeout each
// time. The watcher reads once for the address of the pull request before it takes the lock. That
// read gets the first of `reads`, and the reads after it get all of `reads`. The clock moves one
// minute each time gh listens.
const runWait = (waitArguments: string[], reads: string[], folder: string): CliResult => {
  const remainingReads = [...reads.slice(0, 1), ...reads];
  let elapsed = 0;

  const runGh: RunGh = (ghArguments) => {
    if (ghArguments[0] === 'event') {
      elapsed += 60_000;

      throw new GhExitError('Timed out waiting for events.', 8);
    }

    if (isRepositoryLookup(ghArguments)) {
      return makeRepositoryResponse();
    }

    const answer = remainingReads.shift();

    if (answer === undefined) {
      throw new Error('gh: Bad credentials (HTTP 401)');
    }

    return answer;
  };

  return runWith(['pr', 'wait', ...waitArguments], unusedPaths, {
    ...refuseWait,
    runGh,
    now: () => elapsed,
    findStateFolder: () => folder,
    files: storeFiles,
  });
};

const pendingPullRequest = makePullRequestResponse({ mergeStateStatus: 'UNKNOWN' });
const draftPullRequest = makePullRequestResponse({ isDraft: true });
const closedPullRequest = makePullRequestResponse({ state: 'CLOSED' });

describe('fyr pr wait', () => {
  test('waits until the pull request is ready, prints nothing new and exits 0', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');

    const result = runWait(['30'], [pendingPullRequest, makePullRequestResponse()], folder);

    expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
  });

  test('prints one line per event and exits 0 when the pull request merges', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const moved = makePullRequestResponse({ state: 'MERGED', headRefOid: 'a'.repeat(40) });

    const result = runWait(['30'], [pendingPullRequest, moved], folder);

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        `Head: ${'a'.repeat(40)}`,
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
        'State: merged',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('exits 1 when the pull request closes without a merge', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const result = runWait(['30'], [pendingPullRequest, closedPullRequest], folder);

    expect(result).toEqual({ exitCode: 1, stdout: 'State: closed\n', stderr: '' });
  });

  test('reports that a pull request merged, also when its base branch is gone', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const merged = makePullRequestResponse({ state: 'MERGED', baseRef: null });

    const result = runWait(['30'], [merged], folder);

    expect(result).toEqual({ exitCode: 0, stdout: 'State: merged\n', stderr: '' });
  });

  test('exits 1 when an event needs action', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const commented = makePullRequestResponse({ comments: { nodes: [comment('c-1', 'alice')] } });

    const result = runWait(['30'], [pendingPullRequest, commented], folder);

    expect(result).toEqual({ exitCode: 1, stdout: 'Comment: alice\n', stderr: '' });
  });

  test('waits for ready when --until is not given', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');

    const result = runWait(['30'], [draftPullRequest, closedPullRequest], folder);

    expect(result).toEqual({ exitCode: 1, stdout: 'State: closed\n', stderr: '' });
  });

  test.each([
    { name: 'after the number', waitArguments: ['30', '--until', 'green'] },
    { name: 'before the number', waitArguments: ['--until', 'green', '30'] },
  ])('waits for the condition that --until names $name', ({ waitArguments }) => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');

    const result = runWait(waitArguments, [draftPullRequest], folder);

    expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
  });

  test('waits for the first event with --until any-change', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const behind = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });

    const result = runWait(
      ['30', '--until', 'any-change'],
      [makePullRequestResponse(), behind],
      folder,
    );

    expect(result).toEqual({ exitCode: 0, stdout: 'Merge state: BEHIND\n', stderr: '' });
  });

  test('waits for ready with --until ready', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');

    const result = runWait(
      ['30', '--until', 'ready'],
      [draftPullRequest, closedPullRequest],
      folder,
    );

    expect(result).toEqual({ exitCode: 1, stdout: 'State: closed\n', stderr: '' });
  });

  test('waits for the pull request of the current branch when no number is given', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const ghCalls: string[][] = [];

    const result = runWith(['pr', 'wait'], unusedPaths, {
      ...refuseWait,
      runGh: (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        ghCalls.push(ghArguments);

        return ghCalls.length === 1 ? makeBranchResponse([31]) : makePullRequestResponse();
      },
      findStateFolder: () => folder,
      files: storeFiles,
    });

    expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });

    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual([
      'branch={branch}',
      'number=31',
      'number=31',
    ]);
  });

  test('counts the time to find the pull request of the current branch as part of the timeout', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const ghCalls: string[][] = [];
    let elapsed = 0;

    const result = runWith(['pr', 'wait', '--timeout', '1'], unusedPaths, {
      ...refuseWait,
      runGh: (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        ghCalls.push(ghArguments);

        if (ghArguments[0] === 'event') {
          elapsed += 10_000;

          throw new GhExitError('Timed out waiting for events.', 8);
        }

        if (ghCalls.length > 1) {
          return pendingPullRequest;
        }

        elapsed += 50_000;

        return makeBranchResponse([31]);
      },
      now: () => elapsed,
      findStateFolder: () => folder,
      files: storeFiles,
    });

    expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });

    expect(ghCalls.filter((ghArguments) => ghArguments[0] === 'event')).toEqual([
      expect.arrayContaining(['--timeout', '10s']),
    ]);
  });

  test('reads on an interval and says why on stderr when gh cannot listen', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const reads = [pendingPullRequest, pendingPullRequest, makePullRequestResponse()];
    const sleeps: number[] = [];

    const result = runWith(['pr', 'wait', '30'], unusedPaths, {
      runGh: (ghArguments) => {
        if (ghArguments[0] === 'event') {
          throw new GhExitError('unknown command "event" for "gh"', 1);
        }

        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        return reads.shift() ?? '';
      },
      sleep: (milliseconds) => {
        sleeps.push(milliseconds);
      },
      now: refuseWait.now,
      findStateFolder: () => folder,
      files: storeFiles,
    });

    expect(result).toEqual({
      exitCode: 0,
      stdout: '',
      stderr:
        'fyr: gh event listen failed, so pr wait reads the pull request every 30 seconds: ' +
        'unknown command "event" for "gh"\n',
    });

    expect(sleeps).toEqual([30_000]);
  });

  test('prints that it timed out and exits 3 when the minutes of --timeout pass first', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const reads = [pendingPullRequest, pendingPullRequest, pendingPullRequest];

    const result = runWait(['30', '--timeout', '2'], reads, folder);

    expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });
  });

  test.each([
    { waitArguments: ['--timeout', '1', '--until', 'green', '30'] },
    { waitArguments: ['30', '--until', 'green', '--timeout', '007'] },
  ])('accepts --timeout beside --until, as in $waitArguments', ({ waitArguments }) => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');

    const result = runWait(waitArguments, [draftPullRequest], folder);

    expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
  });

  test('exits 2 when another watcher holds the lock of the pull request', () => {
    const folder = makeTemporaryFolder('fyr-cli-wait-');
    const lockFile = join(folder, `${pullRequestId}.lock`);
    writeFileSync(lockFile, String(process.pid));

    const result = runWait(['30'], [makePullRequestResponse()], folder);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: pr wait stopped: process ${process.pid} already waits for ${pullRequestUrl}\n`,
    });
  });

  test('reports a failure that is not an error as text and exits 2', () => {
    const result = run(['pr', 'wait', '30'], unusedPaths, () => {
      // Throws the string `stopped`, so the failure is no `Error`.
      AbortSignal.abort('stopped').throwIfAborted();

      return '';
    });

    expect(result).toEqual({ exitCode: 2, stdout: '', stderr: 'fyr: pr wait stopped: stopped\n' });
  });

  test.each([
    { waitArguments: ['abc'], problem: "'abc' is not a pull request number" },
    { waitArguments: ['0'], problem: "'0' is not a pull request number" },
    {
      waitArguments: ['2147483648'],
      problem: "'2147483648' is above the largest pull request number, 2147483647",
    },
    { waitArguments: ['30', '31'], problem: "unexpected argument '31' for pr wait" },
    {
      waitArguments: ['30', '--until'],
      problem: '--until needs a condition: ready, green or any-change',
    },
    {
      waitArguments: ['30', '--until', 'merged'],
      problem: "'merged' is not a condition; use ready, green or any-change",
    },
    {
      waitArguments: ['--until', '30'],
      problem: "'30' is not a condition; use ready, green or any-change",
    },
    {
      waitArguments: ['--until', 'green', '30', '--until', 'ready'],
      problem: '--until was given twice',
    },
    { waitArguments: ['30', '--timeout'], problem: '--timeout needs a number of minutes' },
    {
      waitArguments: ['--timeout', '--until', 'green', '30'],
      problem: '--timeout needs a number of minutes',
    },
    {
      waitArguments: ['--until', '--timeout', '5', '30'],
      problem: '--until needs a condition: ready, green or any-change',
    },
    {
      waitArguments: ['--until', '--until', 'green'],
      problem: '--until needs a condition: ready, green or any-change',
    },
    {
      waitArguments: ['--until', '--help'],
      problem: '--until needs a condition: ready, green or any-change',
    },
    {
      waitArguments: ['--timeout', '--until', 'ready'],
      problem: '--timeout needs a number of minutes',
    },
    {
      waitArguments: ['--timeout', '5', '30', '--timeout', '6'],
      problem: '--timeout was given twice',
    },
    {
      waitArguments: ['--timeout', 'abc', '30'],
      problem: "'abc' is not a whole number of minutes",
    },
    { waitArguments: ['--timeout', '1.5'], problem: "'1.5' is not a whole number of minutes" },
    { waitArguments: ['--timeout', '5m'], problem: "'5m' is not a whole number of minutes" },
    { waitArguments: ['--timeout', ''], problem: "'' is not a whole number of minutes" },
    { waitArguments: ['--timeout', '0'], problem: "'0' is below the smallest timeout, 1 minute" },
    {
      waitArguments: ['--timeout', '9007199254740992'],
      problem: "'9007199254740992' is above the largest timeout, 9007199254740991 minutes",
    },
    {
      waitArguments: ['--timeout', '9'.repeat(309)],
      problem: `'${'9'.repeat(309)}' is above the largest timeout, 9007199254740991 minutes`,
    },
    {
      waitArguments: ['--timeout', `-${'9'.repeat(309)}`],
      problem: `'-${'9'.repeat(309)}' is below the smallest timeout, 1 minute`,
    },
    { waitArguments: ['--timeout', '-5'], problem: "'-5' is below the smallest timeout, 1 minute" },
    {
      waitArguments: ['--timeout', '5', '--watch'],
      problem: "unknown option '--watch' for pr wait",
    },
    {
      waitArguments: ['abc', '--timeout', '0'],
      problem: "'0' is below the smallest timeout, 1 minute",
    },
    { waitArguments: ['30', '--watch'], problem: "unknown option '--watch' for pr wait" },
    { waitArguments: ['--help'], problem: "unknown option '--help' for pr wait" },
  ])('rejects $waitArguments without running gh', ({ waitArguments, problem }) => {
    const result = run(['pr', 'wait', ...waitArguments]);

    expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
  });
});
