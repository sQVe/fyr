import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { describe, expect, test } from 'vitest';

import { runCliEffect, runCliTest as run, unusedPaths, usage } from '../../../tests/cliHarness.ts';
import type { CliResult } from '../../../tests/cliHarness.ts';
import { failFileCall, failLockRemoval } from '../../../tests/lockFiles.ts';
import type { ChangeFiles } from '../../../tests/lockFiles.ts';
import {
  comment,
  isRepositoryLookup,
  makeBranchResponse,
  makePullRequestResponse,
  makeRepositoryResponse,
  pullRequestId,
  pullRequestUrl,
} from '../../../tests/pullRequestResponse.ts';
import {
  makeStateFolder,
  refuseTime,
  withStateFolder,
  withTime,
} from '../../../tests/waitServices.ts';
import type { TestTime } from '../../../tests/waitServices.ts';
import { GhCommandError } from '../../core/pr/gh/gh.ts';
import type { RunGh } from '../../core/pr/gh/gh.ts';

// Runs `fyr pr wait` with `runGh`, on the clock of `time`, and with its state in `folder`.
const runWith = (
  waitArguments: string[],
  folder: string,
  runGh: RunGh,
  time: TestTime,
): Effect.Effect<CliResult> =>
  runCliEffect(['pr', 'wait', ...waitArguments], unusedPaths, { runGh }).pipe(
    withTime(time),
    withStateFolder(folder),
    Effect.provide(NodeFileSystem.layer),
  );

// Runs `fyr pr wait` with a gh that names the repository and listens for the whole timeout each
// time. The watcher reads once for the address of the pull request before it takes the lock. That
// read gets the first of `reads`, and the reads after it get all of `reads`. The clock moves one
// minute each time gh listens.
const runWait = (
  waitArguments: string[],
  reads: string[],
  folder: string,
): Effect.Effect<CliResult> => {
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

  return runWith(waitArguments, folder, runGh, { ...refuseTime, now: () => elapsed });
};

// The milliseconds that `gh event listen` waits, from its `--timeout` in whole seconds.
const readListenMilliseconds = (ghArguments: readonly string[]): number => {
  const seconds = ghArguments[ghArguments.indexOf('--timeout') + 1] ?? '';

  return Number.parseInt(seconds, 10) * 1000;
};

const pendingPullRequest = makePullRequestResponse({ mergeStateStatus: 'UNKNOWN' });
const draftPullRequest = makePullRequestResponse({ isDraft: true });
const closedPullRequest = makePullRequestResponse({ state: 'CLOSED' });

// Names the repository, and fails every read of the pull request.
const refuseReads: RunGh = (ghArguments) => {
  if (isRepositoryLookup(ghArguments)) {
    return makeRepositoryResponse();
  }

  throw new GhCommandError({ message: 'gh: Bad credentials (HTTP 401)', exitStatus: 1 });
};

// Files that refuse every link, as a folder without write permission does.
const refuseLinks: ChangeFiles = (files) => ({
  ...files,
  link: (_existingPath, newPath) =>
    Effect.fail(failFileCall('link', newPath, `EACCES: permission denied, link '${newPath}'`)),
});

describe('fyr pr wait', () => {
  it.effect('waits until the pull request is ready, prints nothing new and exits 0', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const result = yield* runWait(
        ['30'],
        [pendingPullRequest, makePullRequestResponse()],
        folder,
      );

      expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    }),
  );

  it.effect('prints one line per event and exits 0 when the pull request merges', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const moved = makePullRequestResponse({ state: 'MERGED', headRefOid: 'a'.repeat(40) });

      const result = yield* runWait(['30'], [pendingPullRequest, moved], folder);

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
    }),
  );

  it.effect('exits 1 when the pull request closes without a merge', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const result = yield* runWait(['30'], [pendingPullRequest, closedPullRequest], folder);

      expect(result).toEqual({ exitCode: 1, stdout: 'State: closed\n', stderr: '' });
    }),
  );

  it.effect('reports that a pull request merged, also when its base branch is gone', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const merged = makePullRequestResponse({ state: 'MERGED', baseRef: null });

      const result = yield* runWait(['30'], [merged], folder);

      expect(result).toEqual({ exitCode: 0, stdout: 'State: merged\n', stderr: '' });
    }),
  );

  it.effect('exits 1 when an event needs action', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const commented = makePullRequestResponse({ comments: { nodes: [comment('c-1', 'alice')] } });

      const result = yield* runWait(['30'], [pendingPullRequest, commented], folder);

      expect(result).toEqual({ exitCode: 1, stdout: 'Comment: alice\n', stderr: '' });
    }),
  );

  it.effect('waits for ready when --until is not given', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const result = yield* runWait(['30'], [draftPullRequest, closedPullRequest], folder);

      expect(result).toEqual({ exitCode: 1, stdout: 'State: closed\n', stderr: '' });
    }),
  );

  it.effect.each([
    { name: 'after the number', waitArguments: ['30', '--until', 'green'] },
    { name: 'before the number', waitArguments: ['--until', 'green', '30'] },
  ])('waits for the condition that --until names $name', ({ waitArguments }) =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const result = yield* runWait(waitArguments, [draftPullRequest], folder);

      expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    }),
  );

  it.effect('waits for the first event with --until any-change', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const behind = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });

      const result = yield* runWait(
        ['30', '--until', 'any-change'],
        [makePullRequestResponse(), behind],
        folder,
      );

      expect(result).toEqual({ exitCode: 0, stdout: 'Merge state: BEHIND\n', stderr: '' });
    }),
  );

  it.effect('waits for ready with --until ready', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const result = yield* runWait(
        ['30', '--until', 'ready'],
        [draftPullRequest, closedPullRequest],
        folder,
      );

      expect(result).toEqual({ exitCode: 1, stdout: 'State: closed\n', stderr: '' });
    }),
  );

  it.effect('waits for the pull request of the current branch when no number is given', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const ghCalls: string[][] = [];

      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        ghCalls.push(ghArguments);

        return ghCalls.length === 1 ? makeBranchResponse([31]) : makePullRequestResponse();
      };

      const result = yield* runWith([], folder, runGh, refuseTime);

      expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });

      expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual([
        'branch={branch}',
        'number=31',
        'number=31',
      ]);
    }),
  );

  it.effect(
    'counts the time to find the pull request of the current branch as part of the timeout',
    () =>
      Effect.gen(function* () {
        const folder = makeStateFolder();
        const ghCalls: string[][] = [];
        let elapsed = 0;

        const runGh: RunGh = (ghArguments) => {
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
        };

        const result = yield* runWith(['--timeout', '1'], folder, runGh, {
          ...refuseTime,
          now: () => elapsed,
        });

        expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });

        expect(ghCalls.filter((ghArguments) => ghArguments[0] === 'event')).toEqual([
          expect.arrayContaining(['--timeout', '10s']),
        ]);
      }),
  );

  it.effect('reads on an interval and says why on stderr when gh cannot listen', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const reads = [pendingPullRequest, pendingPullRequest, makePullRequestResponse()];
      const sleeps: number[] = [];

      const runGh: RunGh = (ghArguments) => {
        if (ghArguments[0] === 'event') {
          throw new GhCommandError({ message: 'unknown command "event" for "gh"', exitStatus: 1 });
        }

        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        return reads.shift() ?? '';
      };

      const result = yield* runWith(['30'], folder, runGh, {
        ...refuseTime,
        sleep: (milliseconds) => {
          sleeps.push(milliseconds);
        },
      });

      expect(result).toEqual({
        exitCode: 0,
        stdout: '',
        stderr:
          'fyr: gh event listen failed, so pr wait reads the pull request every 30 seconds: ' +
          'unknown command "event" for "gh"\n',
      });

      expect(sleeps).toEqual([30_000]);
    }),
  );

  it.effect('prints that it timed out and exits 3 when the minutes of --timeout pass first', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const reads = [pendingPullRequest, pendingPullRequest, pendingPullRequest];

      const result = yield* runWait(['30', '--timeout', '2'], reads, folder);

      expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });
    }),
  );

  it.effect.each([
    '2026-12-09T20:01:30Z',
    '2026-12-09T21:01:30+01:00',
    '2026-12-09T16:31:30-03:30',
    '2026-12-10T20:00:30+23:59',
    '2026-12-08T20:02:30-23:59',
  ])('listens no longer than the time left until the instant of --deadline %s', (instant) =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const listens: string[][] = [];
      let elapsed = 0;

      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        if (ghArguments[0] === 'event') {
          listens.push(ghArguments);
          elapsed += readListenMilliseconds(ghArguments);

          throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
        }

        return pendingPullRequest;
      };

      const result = yield* runWith(['30', '--deadline', instant], folder, runGh, {
        ...refuseTime,
        now: () => 5_000_000 + elapsed,
        wall: () => Date.parse('2026-12-09T20:00:00Z') + elapsed,
      });

      expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });

      expect(listens).toEqual([
        expect.arrayContaining(['--timeout', '60s']),
        expect.arrayContaining(['--timeout', '30s']),
      ]);
    }),
  );

  it.effect('ends at the instant of --deadline also when the machine slept during the wait', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const listens: string[][] = [];
      let slept = 0;
      let elapsed = 0;

      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        if (ghArguments[0] === 'event') {
          listens.push(ghArguments);
          elapsed += readListenMilliseconds(ghArguments);
          slept = 3_600_000;

          throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
        }

        return pendingPullRequest;
      };

      const result = yield* runWith(['30', '--deadline', '2026-12-09T20:01:30Z'], folder, runGh, {
        ...refuseTime,
        now: () => elapsed,
        wall: () => Date.parse('2026-12-09T20:00:00Z') + elapsed + slept,
      });

      expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });
      expect(listens).toEqual([expect.arrayContaining(['--timeout', '60s'])]);
    }),
  );

  it.effect('reads the pull request and exits 3 when the instant of --deadline has passed', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const ghCalls: string[][] = [];

      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        ghCalls.push(ghArguments);

        return pendingPullRequest;
      };

      const result = yield* runWith(['30', '--deadline', '2026-12-09T19:59:59Z'], folder, runGh, {
        ...refuseTime,
        now: () => 0,
        wall: () => Date.parse('2026-12-09T20:00:00Z'),
      });

      expect(result).toEqual({ exitCode: 3, stdout: 'Timed out\n', stderr: '' });

      // The first read finds the pull request for its lock, and the second is the read it watches.
      expect(ghCalls.map((ghArguments) => ghArguments[0])).toEqual(['api', 'api']);
    }),
  );

  it.effect.each([
    { waitArguments: ['--timeout', '1', '--until', 'green', '30'] },
    { waitArguments: ['30', '--until', 'green', '--timeout', '007'] },
  ])('accepts --timeout beside --until, as in $waitArguments', ({ waitArguments }) =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const result = yield* runWait(waitArguments, [draftPullRequest], folder);

      expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    }),
  );

  it.effect('exits 2 when another watcher holds the lock of the pull request', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const lockFile = join(folder, `${pullRequestId}.lock`);
      writeFileSync(lockFile, String(process.pid));

      const result = yield* runWait(['30'], [makePullRequestResponse()], folder);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: pr wait stopped: process ${process.pid} already waits for ${pullRequestUrl}\n`,
      });
    }),
  );

  it.effect('exits 2 with the message of the system, and does not watch, when the lock fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const ghCalls: string[][] = [];

      const runGh: RunGh = (ghArguments) => {
        ghCalls.push(ghArguments);

        return isRepositoryLookup(ghArguments)
          ? makeRepositoryResponse()
          : makePullRequestResponse();
      };

      const result = yield* runCliEffect(['pr', 'wait', '30'], unusedPaths, { runGh }).pipe(
        withTime(refuseTime),
        withStateFolder(folder),
        Effect.updateService(FileSystem.FileSystem, refuseLinks),
        Effect.provide(NodeFileSystem.layer),
      );

      const lockFile = join(folder, `${pullRequestId}.lock`);
      const pullRequestReads = ghCalls.filter((ghArguments) => !isRepositoryLookup(ghArguments));

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: pr wait stopped: EACCES: permission denied, link '${lockFile}'\n`,
      });

      expect(pullRequestReads).toHaveLength(1);
    }),
  );

  it.effect('exits 2 with the message of gh when a read of gh fails', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();

      const result = yield* runCliEffect(['pr', 'wait', '30'], unusedPaths, {
        runGh: refuseReads,
      }).pipe(withTime(refuseTime), withStateFolder(folder), Effect.provide(NodeFileSystem.layer));

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: 'fyr: pr wait stopped: gh: Bad credentials (HTTP 401)\n',
      });
    }),
  );

  it.effect('exits 2 with the failed release of the lock when gh also fails under the lock', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      const lockFile = join(folder, `${pullRequestId}.lock`);
      const remainingReads = [makePullRequestResponse()];

      const runGh: RunGh = (ghArguments) => {
        if (isRepositoryLookup(ghArguments)) {
          return makeRepositoryResponse();
        }

        const answer = remainingReads.shift();

        if (answer === undefined) {
          throw new GhCommandError({ message: 'gh: Bad credentials (HTTP 401)', exitStatus: 1 });
        }

        return answer;
      };

      const unreleasable = failLockRemoval(`EACCES: permission denied, unlink '${lockFile}'`);

      const result = yield* runCliEffect(['pr', 'wait', '30'], unusedPaths, { runGh }).pipe(
        withTime(refuseTime),
        withStateFolder(folder),
        Effect.updateService(FileSystem.FileSystem, unreleasable),
        Effect.provide(NodeFileSystem.layer),
      );

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: pr wait stopped: EACCES: permission denied, unlink '${lockFile}'\n`,
      });
    }),
  );

  it.effect('exits 2 with the message of Node when the saved state cannot be read', () =>
    Effect.gen(function* () {
      const folder = makeStateFolder();
      mkdirSync(join(folder, `${pullRequestId}.json`));

      const result = yield* runWait(['30'], [makePullRequestResponse()], folder);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: 'fyr: pr wait stopped: EISDIR: illegal operation on a directory, read\n',
      });
    }),
  );

  test('reports a failure that is not an error as text and exits 2', () => {
    const result = run(['pr', 'wait', '30'], unusedPaths, () => {
      // Throws the string `stopped`, so the failure is no `Error`.
      AbortSignal.abort('stopped').throwIfAborted();

      return '';
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr wait stopped: stopped\n',
    });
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
    {
      waitArguments: ['30', '--deadline'],
      problem: '--deadline needs an instant, such as 2026-12-09T21:00:00Z',
    },
    {
      waitArguments: ['--deadline', '--until', 'green', '30'],
      problem: '--deadline needs an instant, such as 2026-12-09T21:00:00Z',
    },
    {
      waitArguments: ['--deadline', '2026-12-09T21:00:00Z', '--deadline', '2026-12-09T22:00:00Z'],
      problem: '--deadline was given twice',
    },
    {
      waitArguments: ['--timeout', '5', '--deadline', '2026-12-09T21:00:00Z'],
      problem: 'give --timeout or --deadline, not both',
    },
    ...[
      'tomorrow',
      '',
      '2026-12-09',
      '2026-12-09T21:00:00',
      '2026-12-09T21:00Z',
      '2026-12-09T21:00:00.5Z',
      '2026-12-09 21:00:00Z',
      '2026-02-30T10:00:00Z',
      '2026-12-09T24:00:00Z',
      '2026-12-09T21:60:00Z',
      '2026-12-09T21:00:60Z',
      '2026-12-09T21:00:00+24:00',
      '2026-12-09T21:00:00+01:60',
      '+275760-09-13T00:00:00Z',
    ].map((instant) => ({
      waitArguments: ['30', '--deadline', instant],
      problem:
        `'${instant}' is not an instant; give a date, a time in seconds and an offset, ` +
        'such as 2026-12-09T21:00:00Z',
    })),
    { waitArguments: ['30', '--watch'], problem: "unknown option '--watch' for pr wait" },
    { waitArguments: ['--help'], problem: "unknown option '--help' for pr wait" },
  ])('rejects $waitArguments without running gh', ({ waitArguments, problem }) => {
    const result = run(['pr', 'wait', ...waitArguments]);

    expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
  });
});
