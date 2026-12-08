import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { parseFacts } from '../../../../tests/pullRequestFacts.ts';
import {
  baseHead,
  baseTarget,
  checkRun,
  isRepositoryLookup,
  makeBranchResponse,
  makeRepositoryResponse,
  comment,
  connection,
  earlierHead,
  head,
  makePullRequestResponse,
  pullRequestId,
  pullRequestUrl,
  requiredChecksRule,
  review,
  reviewRequest,
  thread,
  threadComment,
  upToDateRule,
} from '../../../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import { takeSnapshot } from '../events.ts';
import { GhCommandError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { loadSnapshot, saveSnapshot } from './store.ts';
import { findStateFolder, waitForPullRequest } from './wait.ts';
import type { WaitCondition, WaitOutcome, WaitRequest } from './wait.ts';

interface LateFailure {
  afterSeconds: number;
  failure: Error;
}

// What `gh event listen` does: it prints an event at once or after a number of seconds, it listens
// for its whole timeout, or it fails, at once or late.
type Listen = 'event' | 'timeout' | Error | number | LateFailure;

// What a test waits for. A test that leaves out the number waits for the one of the fixture.
interface Wanted extends Omit<WaitRequest, 'number'> {
  number?: number | undefined;
}

interface WaitRun {
  outcome: WaitOutcome;
  events: string[];
  notices: string[];
  sleeps: number[];
  // Each call of gh but the ones that ask which repository gh uses, which `lookups` holds.
  ghCalls: string[][];
  lookups: string[][];
  // The milliseconds that passed on the clock of the test, which moves only while gh listens and
  // while the watcher sleeps.
  elapsed: number;
}

type Recorder = Omit<WaitRun, 'outcome'>;

const lockName = `${pullRequestId}.lock`;
const stateName = `${pullRequestId}.json`;
const renamedUrl = 'https://github.com/sQVe/eld/pull/30';
const movedBaseHead = '8d5d440d6b7802a899220ed134f646d3dbbda777';
const otherUrl = 'https://github.com/sQVe/stomme/pull/30';

// The pull request of the same number in another repository, with a comment of its own.
const otherPullRequest = makePullRequestResponse({
  id: 'PR_kwDOWDyK-M6otHer',
  url: otherUrl,
  comments: { nodes: [comment('comment-1', 'alice')] },
});

const otherPullRequestProblem = new Error(
  `gh now reads ${otherUrl} in place of ${pullRequestUrl}, so the name of the repository ` +
    'went to another one',
);

const requiredRun = (name: string, state: string): Record<string, unknown> => {
  const changes = { isRequired: true };

  return state === 'pending'
    ? checkRun(name, 'IN_PROGRESS', null, changes)
    : checkRun(name, 'COMPLETED', state, changes);
};

const checks = (checkState: string, reviewState: string): Record<string, unknown> => ({
  statusCheckRollup: {
    contexts: connection([
      requiredRun('Check', checkState),
      requiredRun('review / OCR review', reviewState),
    ]),
  },
});

const checkOfApp = (appId: number, state: string): Record<string, unknown> => {
  const run = requiredRun('Check', state);

  run.checkSuite = { app: { databaseId: appId } };

  return run;
};

const checkOfTwoApps = (firstState: string, secondState: string): string =>
  makePullRequestResponse({
    statusCheckRollup: {
      contexts: connection([
        checkOfApp(1, firstState),
        checkOfApp(2, secondState),
        requiredRun('review / OCR review', 'pending'),
      ]),
    },
  });

const ready = makePullRequestResponse();
const pending = makePullRequestResponse(checks('pending', 'pending'));
const halfDone = makePullRequestResponse(checks('SUCCESS', 'pending'));
const failed = makePullRequestResponse(checks('FAILURE', 'pending'));

const conflicting = makePullRequestResponse({
  mergeStateStatus: 'DIRTY',
  mergeable: 'CONFLICTING',
});

const withComment = makePullRequestResponse({
  comments: { nodes: [comment('comment-1', 'alice')] },
});

// The pull request after its base branch moved, with `rules` beside the rule that requires checks.
const onMovedBase = (changes: Record<string, unknown> = {}, rules: unknown[] = []): string =>
  makePullRequestResponse({
    ...changes,
    baseRef: {
      target: { oid: movedBaseHead },
      branchProtectionRule: null,
      rules: connection([requiredChecksRule('Check', 'review / OCR review'), ...rules]),
    },
  });

// What gh prints for a compare of two commits, when the second is `status` of the first and the
// commits up to it change `fileNames`.
const comparisonOf = (status: string, ...fileNames: string[]): string =>
  JSON.stringify({ status, files: fileNames.map((filename) => ({ filename })) });

const comparison = (...fileNames: string[]): string => comparisonOf('ahead', ...fileNames);

const makeRecorder = (): Recorder => ({
  events: [],
  notices: [],
  sleeps: [],
  ghCalls: [],
  lookups: [],
  elapsed: 0,
});

const readListenTimeout = (ghArguments: string[]): number => {
  const timeout = ghArguments[ghArguments.indexOf('--timeout') + 1] ?? '';

  return Number.parseInt(timeout, 10);
};

const isCompare = (ghArguments: string[]): boolean =>
  ghArguments[0] === 'api' && ghArguments[1] !== 'graphql';

// A gh that answers each read with the next of `reads`, each `gh event listen` with the next of
// `listens` and each compare of two commits with the next of `compares`. A call past the end
// fails, so no test waits forever.
const scriptGh = (
  run: Recorder,
  reads: string[],
  listens: Listen[],
  compares: (string | Error)[] = [],
): RunGh => {
  const remainingReads = [...reads];
  const remainingListens = [...listens];
  const remainingCompares = [...compares];

  const takeAnswer = (ghArguments: string[]): string | Error | number | LateFailure | undefined => {
    if (ghArguments[0] === 'event') {
      return remainingListens.shift();
    }

    return isCompare(ghArguments) ? remainingCompares.shift() : remainingReads.shift();
  };

  return (ghArguments) => {
    if (isRepositoryLookup(ghArguments)) {
      run.lookups.push(ghArguments);

      return makeRepositoryResponse();
    }

    run.ghCalls.push(ghArguments);

    const answer = takeAnswer(ghArguments);

    if (answer === undefined) {
      const command = ghArguments.slice(0, 2).join(' ');

      throw new Error(`the test has no answer for gh ${command}`);
    }

    if (answer === 'timeout') {
      run.elapsed += readListenTimeout(ghArguments) * 1000;

      throw new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 });
    }

    if (answer instanceof Error) {
      throw answer;
    }

    if (typeof answer === 'number') {
      run.elapsed += answer * 1000;

      return 'event';
    }

    if (typeof answer === 'object') {
      run.elapsed += answer.afterSeconds * 1000;

      throw answer.failure;
    }

    return answer;
  };
};

const waitWith = (folder: string, wanted: Wanted, run: Recorder, runGh: RunGh): WaitRun => {
  const outcome = waitForPullRequest(
    { number: 30, ...wanted },
    {
      runGh,
      sleep: (milliseconds) => {
        run.sleeps.push(milliseconds);
        run.elapsed += milliseconds;
      },
      now: () => run.elapsed,
      findStateFolder: () => folder,
      files: storeFiles,
    },
    {
      line: (line) => {
        run.events.push(line);
      },
      notice: (text) => {
        run.notices.push(text);
      },
    },
  );

  return { outcome, ...run };
};

const wait = (
  folder: string,
  condition: WaitCondition,
  reads: string[],
  listens: Listen[] = [],
): WaitRun => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const runGh = scriptGh(run, [...addressRead, ...reads], listens);

  return waitWith(folder, { condition, timeoutMinutes: undefined }, run, runGh);
};

const waitAtMost = (
  folder: string,
  timeoutMinutes: number,
  reads: string[],
  listens: Listen[],
): WaitRun => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const runGh = scriptGh(run, [...addressRead, ...reads], listens);

  return waitWith(folder, { condition: 'ready', timeoutMinutes }, run, runGh);
};

const listenTimeouts = (run: WaitRun): number[] =>
  run.ghCalls.filter((ghArguments) => ghArguments[0] === 'event').map(readListenTimeout);

const listenCalls = (run: WaitRun): string[][] =>
  run.ghCalls.filter((ghArguments) => ghArguments[0] === 'event');

const readCount = (run: WaitRun): number =>
  run.ghCalls.filter((ghArguments) => ghArguments[1] === 'graphql').length;

// Waits as `wait` does, with a gh that never reports an event and that answers each compare of
// two base heads with the next of `compares`.
const waitOnBase = (
  folder: string,
  condition: WaitCondition,
  reads: string[],
  compares: (string | Error)[],
): WaitRun => {
  const run = makeRecorder();
  const addressRead = reads.slice(0, 1);
  const listens = reads.map(() => 'timeout' as const);

  const runGh = scriptGh(run, [...addressRead, ...reads], listens, compares);

  return waitWith(folder, { condition, timeoutMinutes: undefined }, run, runGh);
};

describe('waitForPullRequest', () => {
  test('returns at once when the pull request is ready, and reports nothing', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'ready', [ready]);

    expect(run).toEqual({
      outcome: 'met',
      events: [],
      notices: [],
      sleeps: [],
      ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
      lookups: [expect.arrayContaining(['owner={owner}', 'name={repo}'])],
      elapsed: 0,
    });
  });

  test('listens for an event of the pull request, then reads it again', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'ready', [pending, ready], ['event']);

    expect({ outcome: run.outcome, events: run.events, sleeps: run.sleeps }).toEqual({
      outcome: 'met',
      events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
      sleeps: [],
    });

    expect(run.ghCalls.map((ghArguments) => ghArguments[0])).toEqual([
      'api',
      'api',
      'event',
      'api',
    ]);

    expect(listenCalls(run)).toEqual([
      expect.arrayContaining(['listen', '--resource', pullRequestUrl, '--timeout', '60s']),
    ]);
  });

  test('reads the pull request again after gh listened for the whole timeout', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'ready', [pending, pending, ready], ['timeout', 'timeout']);

    expect({ outcome: run.outcome, reads: readCount(run), sleeps: run.sleeps }).toEqual({
      outcome: 'met',
      reads: 4,
      sleeps: [],
    });
  });

  test('reports an event that needs nothing and keeps waiting', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(
      folder,
      'ready',
      [pending, halfDone, halfDone, ready],
      ['event', 'event', 'event'],
    );

    expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
      outcome: 'met',
      events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
      reads: 5,
    });
  });

  test('stops with needs action when a required check fails', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'ready', [pending, failed], ['event']);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Check: failed Check'],
    });
  });

  test('stops with needs action for a new comment, also when the pull request is ready', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'any-change', [pending, withComment], ['event']);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: [
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
        'Comment: alice',
      ],
    });
  });

  test('stops when the pull request merges, before it looks at what needs action', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const merged = makePullRequestResponse({
      state: 'MERGED',
      comments: { nodes: [comment('comment-1', 'alice')] },
    });

    const run = wait(folder, 'ready', [pending, merged], ['event']);

    expect(run.outcome).toBe('merged');
    expect(run.events).toContain('State: merged');
  });

  test('reports a pull request that was merged before the first watcher started', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'any-change', [makePullRequestResponse({ state: 'MERGED' })]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'merged',
      events: ['State: merged'],
    });
  });

  test('stops when the pull request closes without a merge', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const closed = makePullRequestResponse({ state: 'CLOSED' });

    const run = wait(folder, 'ready', [pending, closed], ['event']);

    expect(run.outcome).toBe('closed');
    expect(run.events).toContain('State: closed');
  });

  test('stops for a closed pull request that an earlier watcher reported, and repeats nothing', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const closed = makePullRequestResponse({ state: 'CLOSED' });
    wait(folder, 'ready', [closed]);

    const run = wait(folder, 'ready', [closed]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'closed', events: [] });
  });

  test('waits for green checks only, whatever else keeps the pull request from ready', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const draft = makePullRequestResponse({ isDraft: true, mergeStateStatus: 'BLOCKED' });

    expect(wait(folder, 'green', [draft]).outcome).toBe('met');
  });

  test('does not count a draft as ready', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const draft = makePullRequestResponse({ isDraft: true });

    const run = wait(folder, 'ready', [draft, ready], ['timeout']);

    expect({ outcome: run.outcome, reads: readCount(run) }).toEqual({ outcome: 'met', reads: 3 });
  });

  test('waits for the first event of any kind, also when the pull request is ready', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const moved = makePullRequestResponse({ headRefOid: earlierHead });

    const run = wait(folder, 'any-change', [ready, ready, moved], ['timeout', 'event']);

    expect({ outcome: run.outcome, events: run.events, reads: readCount(run) }).toEqual({
      outcome: 'met',
      events: [
        `Head: ${earlierHead}`,
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
      ],
      reads: 4,
    });
  });

  test('saves what each read found, so the next watcher does not repeat an old comment', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    wait(folder, 'ready', [pending, withComment], ['event']);

    const facts = parseFacts(withComment);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(takeSnapshot(facts));

    const run = wait(folder, 'ready', [withComment]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'met', events: [] });
  });

  test('stops at the first read for a check that failed before any watcher ran, and names it', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'ready', [failed]);

    expect(run).toMatchObject({
      outcome: 'needs-action',
      events: ['Check: failed Check'],
      ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
    });
  });

  test('names at the first read each app whose check of one name failed', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'FAILURE')]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Check: failed Check', 'Check: failed Check'],
    });
  });

  test('names the failed check of one app beside the check of another app that fails now', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'pending')]);

    const run = wait(folder, 'ready', [checkOfTwoApps('FAILURE', 'FAILURE')]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Check: failed Check', 'Check: failed Check'],
    });
  });

  test('stops again after a restart while the check still fails, and names it again', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    wait(folder, 'ready', [pending, failed], ['event']);

    const run = wait(folder, 'ready', [failed]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Check: failed Check'],
    });
  });

  test('stops for a conflict, also when the condition holds', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = wait(folder, 'green', [conflicting]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Merge state: DIRTY'],
    });
  });

  test('stops for a branch that is behind while a rule requires an up-to-date branch', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const behind = makePullRequestResponse({
      mergeStateStatus: 'BEHIND',
      baseRef: {
        target: baseTarget,
        branchProtectionRule: null,
        rules: connection([requiredChecksRule('Check', 'review / OCR review'), upToDateRule]),
      },
    });

    const run = wait(folder, 'ready', [behind]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Merge state: BEHIND'],
    });
  });

  test('keeps waiting for a branch that is behind while no rule requires an up-to-date one', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const behind = makePullRequestResponse({ mergeStateStatus: 'BEHIND' });

    const run = wait(folder, 'ready', [behind, ready], ['timeout']);

    expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome: 'met', events: [] });
  });

  test('reports a move of the base branch that touches a file of the pull request, and keeps waiting', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const reads = [pending, onMovedBase(checks('pending', 'pending')), onMovedBase()];

    const run = waitOnBase(folder, 'ready', reads, [comparison('src/cli.ts', 'package.json')]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: [
        'Base: moved, touches 1 files',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
      ],
    });

    expect(run.ghCalls.filter(isCompare)).toEqual([
      ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
    ]);
  });

  test('reports a base branch that lost commits which touch a file of the pull request', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const compares = [comparisonOf('behind'), comparison('src/cli.ts', 'package.json')];

    const run = waitOnBase(folder, 'any-change', [ready, onMovedBase()], compares);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: ['Base: moved, touches 1 files'],
    });

    expect(run.ghCalls.filter(isCompare)).toEqual([
      ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
      ['api', `repos/sQVe/fyr/compare/${movedBaseHead}...${baseHead}?per_page=1`],
    ]);
  });

  test('reports a move without a count when gh prints a compare that cannot be read, and saves the new base head', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const withoutFiles = JSON.stringify({ status: 'ahead' });

    const run = waitOnBase(folder, 'any-change', [ready, onMovedBase()], [withoutFiles]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: ['Base: moved'],
    });

    expect(loadSnapshot(folder, pullRequestId, storeFiles)?.baseHead).toBe(movedBaseHead);
  });

  test('reports a move without a count and compares nothing when GitHub has no list of the files of the pull request', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const withoutFiles = makePullRequestResponse({ files: null });

    const run = waitOnBase(folder, 'any-change', [withoutFiles, onMovedBase({ files: null })], []);

    expect({
      outcome: run.outcome,
      events: run.events,
      compares: run.ghCalls.filter(isCompare),
    }).toEqual({ outcome: 'met', events: ['Base: moved'], compares: [] });
  });

  test('ends a wait for any change with a move of the base branch', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = waitOnBase(
      folder,
      'any-change',
      [ready, onMovedBase()],
      [comparison('src/cli.ts')],
    );

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: ['Base: moved, touches 1 files'],
    });
  });

  test('keeps waiting after a move of the base branch, also while a rule requires an up-to-date branch', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const rules = [upToDateRule];

    const reads = [
      pending,
      onMovedBase(checks('pending', 'pending'), rules),
      onMovedBase({}, rules),
    ];

    const run = waitOnBase(folder, 'ready', reads, [comparison('src/cli.ts')]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: [
        'Base: moved, touches 1 files',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
      ],
    });
  });

  test('reports at the start a move of the base branch from while no watcher ran', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    wait(folder, 'ready', [ready]);

    const changes = comparison('docs/development.md', 'src/cli.ts');
    const run = waitOnBase(folder, 'green', [onMovedBase()], [changes]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: ['Base: moved, touches 2 files'],
    });
  });

  test('saves the base head of a move that touches no file, and compares that move once', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const pendingOnMovedBase = onMovedBase(checks('pending', 'pending'));
    const reads = [pending, pendingOnMovedBase, pendingOnMovedBase, onMovedBase()];

    const run = waitOnBase(folder, 'ready', reads, [comparison('package.json')]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
    });

    expect(run.ghCalls.filter(isCompare)).toHaveLength(1);
    expect(loadSnapshot(folder, pullRequestId, storeFiles)?.baseHead).toBe(movedBaseHead);
  });

  test('reports a move without a count when gh fails the compare, and saves the new base head', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const failure = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });
    const pendingOnMovedBase = onMovedBase(checks('pending', 'pending'));
    const reads = [pending, pendingOnMovedBase, pendingOnMovedBase, onMovedBase()];

    const run = waitOnBase(folder, 'ready', reads, [failure]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: [
        'Base: moved',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
      ],
    });

    expect(run.ghCalls.filter(isCompare)).toHaveLength(1);
    expect(loadSnapshot(folder, pullRequestId, storeFiles)?.baseHead).toBe(movedBaseHead);
  });

  test('ends a wait for any change with a move whose compare gh fails', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const failure = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });

    const run = waitOnBase(folder, 'any-change', [ready, onMovedBase()], [failure]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'met',
      events: ['Base: moved'],
    });
  });

  test('passes on a failure to start gh for the compare, and keeps the base head it saved', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const failure = new GhCommandError({
      message: 'gh could not start: spawn gh ENOENT',
      exitStatus: null,
    });

    const reads = [pending, onMovedBase(checks('pending', 'pending'))];

    expect(() => waitOnBase(folder, 'ready', reads, [failure])).toThrow(failure);
    expect(loadSnapshot(folder, pullRequestId, storeFiles)?.baseHead).toBe(baseHead);
    expect(readdirSync(folder)).toEqual([stateName]);
  });

  test('says that it timed out when the time passes with nothing to exit for', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = waitAtMost(folder, 2, [pending, pending, pending], ['timeout', 'timeout']);

    expect({ outcome: run.outcome, events: run.events, elapsed: run.elapsed }).toEqual({
      outcome: 'timed-out',
      events: ['Timed out'],
      elapsed: 120_000,
    });

    expect(listenTimeouts(run)).toEqual([60, 60]);
  });

  test('listens only for the time that is left, in whole seconds', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = waitAtMost(folder, 1, [pending, pending, pending], [44.5, 'timeout']);

    expect(run.outcome).toBe('timed-out');
    expect(listenTimeouts(run)).toEqual([60, 16]);
  });

  test('sleeps only for the time that is left when gh cannot listen', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const failure = new GhCommandError({
      message: 'unknown command "event" for "gh"',
      exitStatus: 1,
    });

    const run = waitAtMost(folder, 1, [pending, pending, pending, pending], [15, failure]);

    expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
      outcome: 'timed-out',
      sleeps: [30_000, 15_000],
      elapsed: 60_000,
    });
  });

  test('sleeps only for the time that is left after gh fails to listen late', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const failure = new GhCommandError({
      message: 'unknown command "event" for "gh"',
      exitStatus: 1,
    });

    const run = waitAtMost(folder, 1, [pending, pending], [{ afterSeconds: 55, failure }]);

    expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
      outcome: 'timed-out',
      sleeps: [5000],
      elapsed: 60_000,
    });
  });

  test.each([60, 61])(
    'does not sleep after gh fails to listen for %s of the 60 seconds that were left',
    (afterSeconds) => {
      const folder = makeTemporaryFolder('fyr-wait-');

      const failure = new GhCommandError({
        message: 'unknown command "event" for "gh"',
        exitStatus: 1,
      });

      const run = waitAtMost(folder, 1, [pending, pending], [{ afterSeconds, failure }]);

      expect({ outcome: run.outcome, sleeps: run.sleeps, elapsed: run.elapsed }).toEqual({
        outcome: 'timed-out',
        sleeps: [],
        elapsed: afterSeconds * 1000,
      });
    },
  );

  test('prints what the read at the end of the time finds before it says that it timed out', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = waitAtMost(folder, 1, [pending, halfDone], ['timeout']);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'timed-out',
      events: ['Check: passed Check', 'Timed out'],
    });

    const facts = parseFacts(halfDone);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(takeSnapshot(facts));
  });

  test.each([
    { name: 'holds the condition', last: ready, outcome: 'met' },
    { name: 'needs action', last: failed, outcome: 'needs-action' },
  ])('does not time out when the read at the end of the time $name', ({ last, outcome }) => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const run = waitAtMost(folder, 1, [pending, last], ['timeout']);

    expect(run.outcome).toBe(outcome);
    expect(run.events).not.toContain('Timed out');
  });

  test('waits past any time when no timeout is given', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const listens = Array.from({ length: 6 }, () => 'timeout' as const);
    const reads = [...Array.from({ length: 6 }, () => pending), ready];

    const run = wait(folder, 'ready', reads, listens);

    expect({ outcome: run.outcome, elapsed: run.elapsed }).toEqual({
      outcome: 'met',
      elapsed: 360_000,
    });
  });

  test.each([
    { reported: 'MERGED', outcome: 'merged', events: ['State: merged'] },
    { reported: 'CLOSED', outcome: 'closed', events: ['State: closed'] },
  ])(
    'names no problem of a pull request that GitHub reports as $reported',
    ({ reported, outcome, events }) => {
      const folder = makeTemporaryFolder('fyr-wait-');

      const ended = makePullRequestResponse({
        ...checks('FAILURE', 'FAILURE'),
        state: reported,
        mergeStateStatus: 'DIRTY',
      });

      const run = wait(folder, 'ready', [ended]);

      expect({ outcome: run.outcome, events: run.events }).toEqual({ outcome, events });
    },
  );

  test('reports at the start what arrived while no watcher ran', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const earlier = parseFacts(makePullRequestResponse({ headRefOid: earlierHead }));
    saveSnapshot(folder, pullRequestId, takeSnapshot(earlier), storeFiles);

    const run = wait(folder, 'ready', [withComment]);

    expect(run).toMatchObject({
      outcome: 'needs-action',
      events: [
        `Head: ${head}`,
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Checks: finished',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Comment: alice',
      ],
      ghCalls: [expect.arrayContaining(['number=30']), expect.arrayContaining(['number=30'])],
    });
  });

  test('reports the review of a bot once the bot is asked no longer, when the review arrived while the bot was asked', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const bot = 'copilot-pull-request-reviewer';
    const reviewRequests = connection([reviewRequest('Bot', bot)]);
    const asked = makePullRequestResponse({ reviews: connection([]), reviewRequests });
    const reviews = connection([review('Bot', bot, 'COMMENTED', head)]);
    const askedAfterReview = makePullRequestResponse({ reviews, reviewRequests });

    const firstRun = wait(folder, 'ready', [asked, askedAfterReview], ['timeout']);
    const secondRun = wait(folder, 'ready', [ready]);

    expect([firstRun, secondRun]).toMatchObject([
      { outcome: 'needs-action', events: [`Review: COMMENTED ${bot}`] },
      { outcome: 'met', events: [`Bot review: this-head ${bot}`] },
    ]);
  });

  test('reports no review of a bot for a reply that the bot wrote while it was asked', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const bot = 'copilot-pull-request-reviewer';
    const reviewRequests = connection([reviewRequest('Bot', bot)]);
    const replyReview = { ...review('Bot', bot, 'COMMENTED', head), id: 'review-of-reply' };

    const reviewThreads = connection([
      thread(true, [
        threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
        threadComment('reply-1', bot, 'thread-1', 'review-of-reply'),
      ]),
    ]);

    const replied = { reviews: connection([replyReview]), reviewThreads };
    const asked = makePullRequestResponse({ reviews: connection([]), reviewRequests });
    const askedAfterReply = makePullRequestResponse({ ...replied, reviewRequests });
    const cleared = makePullRequestResponse(replied);

    const firstRun = wait(folder, 'ready', [asked, askedAfterReply], ['timeout']);
    const secondRun = wait(folder, 'ready', [cleared]);

    expect([firstRun, secondRun]).toMatchObject([
      { outcome: 'needs-action', events: [`Reply: ${bot}`] },
      { outcome: 'met', events: [] },
    ]);
  });

  test('compares and saves a read from after it took the lock, not the one from before', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const pendingWithComment = makePullRequestResponse({
      ...checks('pending', 'pending'),
      comments: { nodes: [comment('comment-1', 'alice')] },
    });

    const run = makeRecorder();
    const answer = scriptGh(run, [pending, pendingWithComment, ready], ['timeout']);

    // Between the first read of this watcher and its lock, another watcher reports the comment of
    // alice, saves that and stops.
    const runGh: RunGh = (ghArguments) => {
      const isFirstCall = run.ghCalls.length === 0;
      const output = answer(ghArguments);

      if (isFirstCall) {
        const reported = parseFacts(pendingWithComment);

        saveSnapshot(folder, pullRequestId, takeSnapshot(reported), storeFiles);
      }

      return output;
    };

    const wanted: Wanted = { condition: 'ready', timeoutMinutes: undefined };
    const { outcome, events } = waitWith(folder, wanted, run, runGh);

    expect({ outcome, events }).toEqual({
      outcome: 'met',
      events: ['Check: passed Check', 'Check: passed review / OCR review', 'Checks: finished'],
    });
  });

  test('keeps its state under the ID of the pull request when the repository is renamed', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const renamedPending = makePullRequestResponse({
      ...checks('pending', 'pending'),
      url: renamedUrl,
    });

    const renamedReady = makePullRequestResponse({ url: renamedUrl });

    const run = wait(
      folder,
      'ready',
      [pending, renamedPending, renamedReady],
      ['timeout', 'timeout'],
    );

    const lastFacts = parseFacts(renamedReady);

    expect(run.outcome).toBe('met');
    expect(readdirSync(folder)).toEqual([stateName]);
    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(takeSnapshot(lastFacts));
  });

  test('reports after a rename of the repository what arrived since a watcher from before it', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    wait(folder, 'ready', [ready]);

    const renamed = makePullRequestResponse({
      url: renamedUrl,
      comments: { nodes: [comment('comment-1', 'alice')] },
    });

    const run = wait(folder, 'ready', [renamed]);

    expect({ outcome: run.outcome, events: run.events }).toEqual({
      outcome: 'needs-action',
      events: ['Comment: alice'],
    });
  });

  test('stops when a later read returns another pull request, and saves and reports nothing of it', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const run = makeRecorder();
    const runGh = scriptGh(run, [pending, pending, otherPullRequest], ['timeout']);
    const wanted: Wanted = { condition: 'ready', timeoutMinutes: undefined };

    expect(() => waitWith(folder, wanted, run, runGh)).toThrow(otherPullRequestProblem);

    const watchedFacts = parseFacts(pending);

    expect(run.events).toEqual([]);
    expect(readdirSync(folder)).toEqual([stateName]);
    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(takeSnapshot(watchedFacts));
  });

  test('stops when the first read after the lock returns another pull request', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const run = makeRecorder();
    const runGh = scriptGh(run, [pending, otherPullRequest], []);
    const wanted: Wanted = { condition: 'ready', timeoutMinutes: undefined };

    expect(() => waitWith(folder, wanted, run, runGh)).toThrow(otherPullRequestProblem);
    expect(run.events).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
  });

  test('asks gh once which repository it uses, before every other call, and names that one in each of them', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const run = makeRecorder();
    const allCalls: string[][] = [];
    const reads = [makeBranchResponse([30]), pending, pending, onMovedBase()];
    const answer = scriptGh(run, reads, ['timeout'], [comparison('src/cli.ts')]);

    const runGh: RunGh = (ghArguments) => {
      allCalls.push(ghArguments);

      return answer(ghArguments);
    };

    const wanted: Wanted = { number: undefined, condition: 'ready', timeoutMinutes: undefined };
    const { outcome } = waitWith(folder, wanted, run, runGh);
    const laterCalls = allCalls.slice(1);
    const queries = laterCalls.filter((ghArguments) => ghArguments[1] === 'graphql');
    const namedRepositories = queries.map((ghArguments) => ghArguments.slice(2, 6));
    const leftToGh = laterCalls.flat().filter((argument) => /\{(?:owner|repo)\}/u.test(argument));

    expect(outcome).toBe('met');
    expect(run.lookups).toEqual([allCalls[0]]);
    expect(leftToGh).toEqual([]);

    expect(namedRepositories).toEqual([
      ['-f', 'owner=sQVe', '-f', 'name=fyr'],
      ['-f', 'owner=sQVe', '-f', 'name=fyr'],
      ['-f', 'owner=sQVe', '-f', 'name=fyr'],
      ['-f', 'owner=sQVe', '-f', 'name=fyr'],
    ]);

    expect(laterCalls.filter(isCompare)).toEqual([
      ['api', `repos/sQVe/fyr/compare/${baseHead}...${movedBaseHead}?per_page=1`],
    ]);
  });

  test('refuses after a rename of the repository while a watcher from before it holds the lock', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const renamed = makePullRequestResponse({ url: renamedUrl });
    writeFileSync(join(folder, lockName), String(process.pid));

    expect(() => wait(folder, 'ready', [renamed])).toThrow(
      new Error(`process ${process.pid} already waits for ${renamedUrl}`),
    );
  });

  test('refuses while another watcher holds the lock of the pull request, and changes nothing', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(process.pid));

    const calls: string[][] = [];
    const lines: string[] = [];

    const waitAgain = (): WaitOutcome =>
      waitForPullRequest(
        { number: 30, condition: 'ready', timeoutMinutes: undefined },
        {
          runGh: (ghArguments) => {
            if (isRepositoryLookup(ghArguments)) {
              return makeRepositoryResponse();
            }

            calls.push(ghArguments);

            return makePullRequestResponse({ state: 'MERGED' });
          },
          sleep: () => {
            lines.push('sleep');
          },
          now: () => 0,
          findStateFolder: () => folder,
          files: storeFiles,
        },
        { line: (line) => lines.push(line), notice: (text) => lines.push(text) },
      );

    expect(waitAgain).toThrow(
      new Error(`process ${process.pid} already waits for ${pullRequestUrl}`),
    );

    expect({ reads: calls.length, lines, files: readdirSync(folder) }).toEqual({
      reads: 1,
      lines: [],
      files: [lockName],
    });
  });

  test('gives the lock back when it stops', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    wait(folder, 'ready', [ready]);

    expect(readdirSync(folder)).toEqual([stateName]);
  });

  test('passes on a failure of gh and gives the lock back', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const failure = new GhCommandError({
      message: 'gh: Bad credentials (HTTP 401)',
      exitStatus: 1,
    });

    expect(() => wait(folder, 'ready', [pending], ['event'])).toThrow(
      new Error('the test has no answer for gh api graphql'),
    );

    expect(existsSync(join(folder, lockName))).toBe(false);

    expect(() =>
      waitForPullRequest(
        { number: 30, condition: 'ready', timeoutMinutes: undefined },
        {
          runGh: () => {
            throw failure;
          },
          sleep: () => {},
          now: () => 0,
          findStateFolder: () => folder,
          files: storeFiles,
        },
        { line: () => {}, notice: () => {} },
      ),
    ).toThrow(failure);
  });

  test('reads on an interval once gh cannot listen, and says so once', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const failure = new GhCommandError({
      message: 'unknown command "event" for "gh"',
      exitStatus: 1,
    });

    const run = wait(folder, 'ready', [pending, pending, pending, ready], [failure]);

    expect({ outcome: run.outcome, sleeps: run.sleeps, notices: run.notices }).toEqual({
      outcome: 'met',
      sleeps: [30_000, 30_000, 30_000],
      notices: [
        'gh event listen failed, so pr wait reads the pull request every 30 seconds: ' +
          'unknown command "event" for "gh"',
      ],
    });

    expect(listenCalls(run)).toHaveLength(1);
  });

  test('stops on a bug while it listens, instead of reading on an interval', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const bug = new TypeError('the listen step broke');

    expect(() => wait(folder, 'ready', [pending, pending, ready], [bug])).toThrow(bug);
  });
});

// Git sets these while a hook runs, and they would point git at the repository of the hook.
const otherVariables = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'));
const gitEnvironment = Object.fromEntries(otherVariables);

const runGit = (folder: string, gitArguments: string[]): void => {
  const identity = ['-c', 'user.name=fyr', '-c', 'user.email=fyr@example.com'];

  const result = spawnSync('git', [...identity, ...gitArguments], {
    cwd: folder,
    encoding: 'utf8',
    env: gitEnvironment,
  });

  if (result.status !== 0) {
    throw new Error(`git ${gitArguments.join(' ')} failed: ${result.stderr}`);
  }
};

describe('findStateFolder', () => {
  test('names a folder inside the git folder of the repository', () => {
    const repository = makeTemporaryFolder('fyr-wait-repository-');
    runGit(repository, ['init', '--quiet']);
    mkdirSync(join(repository, 'src'));

    const folder = findStateFolder(join(repository, 'src'), gitEnvironment);

    expect(folder).toBe(join(repository, '.git/fyr/pr-wait'));
  });

  test('names the same folder from a second worktree of the repository', () => {
    const repository = makeTemporaryFolder('fyr-wait-repository-');
    const worktree = join(makeTemporaryFolder('fyr-wait-worktree-'), 'feature');
    runGit(repository, ['init', '--quiet']);
    runGit(repository, ['commit', '--quiet', '--allow-empty', '--no-verify', '-m', 'Start']);
    runGit(repository, ['worktree', 'add', '--quiet', worktree]);

    const folder = findStateFolder(worktree, gitEnvironment);

    expect(folder).toBe(join(repository, '.git/fyr/pr-wait'));
  });

  test('keeps a space at the end and a line feed inside the name of the git folder', () => {
    const repository = makeTemporaryFolder('fyr-wait-repository-');
    const gitFolder = join(makeTemporaryFolder('fyr-wait-git-'), 'git\nfolder ');
    runGit(repository, ['init', '--quiet', '--separate-git-dir', gitFolder]);

    const folder = findStateFolder(repository, gitEnvironment);

    expect(folder).toBe(join(gitFolder, 'fyr/pr-wait'));
  });

  test('fails with the message of git outside a repository', () => {
    const folder = makeTemporaryFolder('fyr-wait-no-repository-');
    const environment = { ...gitEnvironment, GIT_CEILING_DIRECTORIES: folder };

    expect(() => findStateFolder(folder, environment)).toThrow(
      /^git could not find the repository: fatal: not a git repository/u,
    );
  });

  test('fails with the spawn error when git is not installed', () => {
    const folder = makeTemporaryFolder('fyr-wait-no-git-');

    expect(() => findStateFolder(folder, { PATH: folder })).toThrow(
      new Error('git could not start: spawnSync git ENOENT'),
    );
  });
});
