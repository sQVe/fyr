import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { head, pullRequestUrl } from '../../../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import type { Snapshot } from '../events.ts';
import { loadSnapshot, saveSnapshot, takeLock } from './waitStore.ts';

type Moment = 'beforeFirstChange' | 'beforeLink';

// What another watcher does while `takeLock` runs: once, right before `takeLock` first changes the
// lock, or right before it makes its own.
const otherWatcher = vi.hoisted(() => {
  const actions: Record<Moment, (() => void) | undefined> = {
    beforeFirstChange: undefined,
    beforeLink: undefined,
  };

  const act = (moment: Moment): void => {
    const action = actions[moment];

    actions[moment] = undefined;
    action?.();
  };

  return { actions, act };
});

vi.mock(import('node:fs'), async (importOriginal) => {
  const original = await importOriginal();

  const removeAfterWatcher: typeof original.rmSync = (path, options) => {
    if (String(path).endsWith('.lock')) {
      otherWatcher.act('beforeFirstChange');
    }

    original.rmSync(path, options);
  };

  const linkAfterWatcher: typeof original.linkSync = (existingPath, newPath) => {
    otherWatcher.act('beforeFirstChange');
    otherWatcher.act('beforeLink');
    original.linkSync(existingPath, newPath);
  };

  return { ...original, rmSync: removeAfterWatcher, linkSync: linkAfterWatcher };
});

const otherUrl = 'https://github.com/sQVe/fyr/pull/31';
const lockName = 'https%3A%2F%2Fgithub.com%2FsQVe%2Ffyr%2Fpull%2F30.lock';
const stateName = 'https%3A%2F%2Fgithub.com%2FsQVe%2Ffyr%2Fpull%2F30.json';

const snapshot: Snapshot = {
  head,
  state: 'open',
  mergeState: 'BLOCKED',
  checks: [
    { name: 'Check', state: 'passed' },
    { name: 'Changeset required', state: 'missing' },
  ],
  botReviewIds: ['review-2', 'review-1'],
  activityIds: ['comment-1', 'review-1'],
};

// The process ID of a process that has ended.
const findEndedProcess = (): number => {
  const result = spawnSync(process.execPath, ['--version']);

  return result.pid;
};

describe('takeLock', () => {
  afterEach(() => {
    otherWatcher.actions.beforeFirstChange = undefined;
    otherWatcher.actions.beforeLink = undefined;
  });

  test('takes the lock, in a folder it makes, and names this process in it', () => {
    const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

    const lock = takeLock(folder, pullRequestUrl);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('refuses while the process that holds the lock runs, and leaves the lock', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    takeLock(folder, pullRequestUrl);

    const second = takeLock(folder, pullRequestUrl);

    expect(second).toEqual({ outcome: 'held', pid: process.pid });
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('refuses while a process of another user holds the lock', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), '1');

    expect(takeLock(folder, pullRequestUrl)).toEqual({ outcome: 'held', pid: 1 });
  });

  test('takes over the lock of a process that has ended', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(findEndedProcess()));

    const lock = takeLock(folder, pullRequestUrl);

    expect(lock.outcome).toBe('taken');
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test.each(['', 'watcher', '0', '-1', '12 34', '1.5', '2147483648', '99999999999999999999'])(
    "takes over a lock that holds '%s' in place of a process ID",
    (content) => {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, lockName), content);

      const lock = takeLock(folder, pullRequestUrl);

      expect(lock.outcome).toBe('taken');
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    },
  );

  test.each([
    { name: 'right after this one looked for a holder', moment: 'beforeFirstChange' },
    { name: 'right before this one makes its lock', moment: 'beforeLink' },
  ] as const)('refuses, and leaves the lock, when another watcher takes it $name', ({ moment }) => {
    const folder = makeTemporaryFolder('fyr-wait-');

    otherWatcher.actions[moment] = () => {
      writeFileSync(join(folder, lockName), '1');
    };

    const lock = takeLock(folder, pullRequestUrl);

    expect(lock).toEqual({ outcome: 'held', pid: 1 });
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe('1');
  });

  test('takes the lock that another watcher took first when that watcher has ended', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const endedProcess = findEndedProcess();

    otherWatcher.actions.beforeLink = () => {
      writeFileSync(join(folder, lockName), String(endedProcess));
    };

    const lock = takeLock(folder, pullRequestUrl);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('takes over the lock of an ended process that another watcher removes first', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(findEndedProcess()));

    otherWatcher.actions.beforeFirstChange = () => {
      rmSync(join(folder, lockName));
    };

    const lock = takeLock(folder, pullRequestUrl);

    expect(lock.outcome).toBe('taken');
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('passes on a failure to read the lock, and changes nothing', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    mkdirSync(join(folder, lockName));

    expect(() => takeLock(folder, pullRequestUrl)).toThrow(/^EISDIR: /u);
    expect(readdirSync(folder)).toEqual([lockName]);
  });

  test('passes on a failure to make the lock, and leaves no file', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const failure = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });

    otherWatcher.actions.beforeLink = () => {
      throw failure;
    };

    expect(() => takeLock(folder, pullRequestUrl)).toThrow(failure);
    expect(readdirSync(folder)).toEqual([]);
  });

  test('releases without a failure a lock that goes away while it is released', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lock = takeLock(folder, pullRequestUrl);

    if (lock.outcome !== 'taken') {
      throw new Error('the lock was not taken');
    }

    otherWatcher.actions.beforeFirstChange = () => {
      rmSync(join(folder, lockName));
    };

    lock.release();

    expect(readdirSync(folder)).toEqual([]);
  });

  test('leaves a lock that another process holds when it is released', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lock = takeLock(folder, pullRequestUrl);
    writeFileSync(join(folder, lockName), '1');

    if (lock.outcome !== 'taken') {
      throw new Error('the lock was not taken');
    }

    lock.release();

    expect(readFileSync(join(folder, lockName), 'utf8')).toBe('1');
  });

  test('gives the lock back when it is released', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const first = takeLock(folder, pullRequestUrl);

    if (first.outcome !== 'taken') {
      throw new Error('the first lock was not taken');
    }

    first.release();

    expect(readdirSync(folder)).toEqual([]);
    expect(takeLock(folder, pullRequestUrl).outcome).toBe('taken');
  });

  test('releases a lock whose file is already gone without a failure', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lock = takeLock(folder, pullRequestUrl);
    rmSync(join(folder, lockName));

    if (lock.outcome !== 'taken') {
      throw new Error('the lock was not taken');
    }

    lock.release();

    expect(readdirSync(folder)).toEqual([]);
  });

  test('locks each pull request on its own', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    takeLock(folder, pullRequestUrl);

    expect(takeLock(folder, otherUrl).outcome).toBe('taken');
  });
});

describe('saveSnapshot and loadSnapshot', () => {
  test('loads nothing when no snapshot was saved', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    expect(loadSnapshot(folder, pullRequestUrl)).toBeUndefined();
  });

  test('loads the snapshot that was saved for the pull request', () => {
    const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

    saveSnapshot(folder, pullRequestUrl, snapshot);
    saveSnapshot(folder, otherUrl, { ...snapshot, state: 'merged' });

    expect(loadSnapshot(folder, pullRequestUrl)).toEqual(snapshot);
    expect(readdirSync(folder)).toHaveLength(2);
    expect(existsSync(join(folder, stateName))).toBe(true);
  });

  test('replaces the snapshot that was saved before', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const later: Snapshot = { ...snapshot, state: 'closed', checks: [], activityIds: [] };

    saveSnapshot(folder, pullRequestUrl, snapshot);
    saveSnapshot(folder, pullRequestUrl, later);

    expect(loadSnapshot(folder, pullRequestUrl)).toEqual(later);
    expect(readdirSync(folder)).toEqual([stateName]);
  });

  test('refuses a file that is not JSON and names it', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, stateName), '{"head":');

    expect(() => loadSnapshot(folder, pullRequestUrl)).toThrow(
      new Error(
        `the saved state in ${join(folder, stateName)} is not JSON; delete the file to start again`,
      ),
    );
  });

  test.each([
    { name: 'a value that is not an object', saved: [snapshot] },
    { name: 'nothing', saved: null },
    { name: 'a head that is not a string', saved: { ...snapshot, head: 42 } },
    { name: 'a state it does not know', saved: { ...snapshot, state: 'draft' } },
    {
      name: 'a state that is the name of an object method',
      saved: { ...snapshot, state: 'toString' },
    },
    { name: 'a merge state that is not a string', saved: { ...snapshot, mergeState: null } },
    { name: 'checks that are not a list', saved: { ...snapshot, checks: {} } },
    { name: 'a check that is not an object', saved: { ...snapshot, checks: ['Check'] } },
    { name: 'a check that is nothing', saved: { ...snapshot, checks: [null] } },
    { name: 'a check that is a list', saved: { ...snapshot, checks: [[]] } },
    {
      name: 'a check without a name',
      saved: { ...snapshot, checks: [{ state: 'passed' }] },
    },
    {
      name: 'a check in a state it does not know',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 'green' }] },
    },
    {
      name: 'a check whose state is not a string',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 1 }] },
    },
    {
      name: 'a check whose state is a list that names a state',
      saved: { ...snapshot, checks: [{ name: 'Check', state: ['passed'] }] },
    },
    { name: 'a state that is a list that names a state', saved: { ...snapshot, state: ['open'] } },
    { name: 'bot reviews that are not a list', saved: { ...snapshot, botReviewIds: 'review-1' } },
    { name: 'a bot review that is not a string', saved: { ...snapshot, botReviewIds: [7] } },
    {
      name: 'the bots of an earlier format in place of their reviews',
      saved: { ...snapshot, botReviewIds: undefined, botsOnHead: ['github-actions'] },
    },
    { name: 'activity that is not a list', saved: { ...snapshot, activityIds: null } },
    { name: 'activity that is not a string', saved: { ...snapshot, activityIds: [{}] } },
  ])('refuses a file that holds $name', ({ saved }) => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, stateName), JSON.stringify(saved));

    expect(() => loadSnapshot(folder, pullRequestUrl)).toThrow(
      new Error(
        `the saved state in ${join(folder, stateName)} is not a snapshot of a pull request; ` +
          'delete the file to start again',
      ),
    );
  });

  test.each(['passed', 'failed', 'pending', 'skipped', 'neutral', 'missing'] as const)(
    'loads a check that is %s',
    (state) => {
      const folder = makeTemporaryFolder('fyr-wait-');
      const saved: Snapshot = { ...snapshot, checks: [{ name: 'Check', state }] };

      saveSnapshot(folder, pullRequestUrl, saved);

      expect(loadSnapshot(folder, pullRequestUrl)).toEqual(saved);
    },
  );

  test.each(['open', 'merged', 'closed'] as const)('loads a pull request that is %s', (state) => {
    const folder = makeTemporaryFolder('fyr-wait-');

    saveSnapshot(folder, pullRequestUrl, { ...snapshot, state });

    expect(loadSnapshot(folder, pullRequestUrl)).toEqual({ ...snapshot, state });
  });
});
