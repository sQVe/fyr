import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  refuseWait,
  runCliTest as run,
  runCliWith as runWith,
  unusedPaths,
  usage,
} from '../../../tests/cliHarness.ts';
import type { CliResult } from '../../../tests/cliHarness.ts';
import {
  comment,
  isRepositoryLookup,
  makeBranchResponse,
  makePullRequestResponse,
  makeRepositoryResponse,
  pullRequestId,
  pullRequestUrl,
} from '../../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { GhCommandError } from '../../core/pr/gh/gh.ts';
import type { RunGh } from '../../core/pr/gh/gh.ts';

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

      throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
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

          throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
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
          throw new GhCommandError({ message: 'unknown command "event" for "gh"', exitStatus: 1 });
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
