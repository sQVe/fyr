import { spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { baseHead, head, pullRequestId } from '../../../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import type { Snapshot } from '../events.ts';
import { loadSnapshot, saveSnapshot, takeLock } from './waitStore.ts';
import type { StoreFiles } from './waitStore.ts';

type Moment = 'beforeFirstChange' | 'beforeLink';

// Files on which another watcher acts while `takeLock` runs: once for each moment, right before
// `takeLock` first changes the lock, or right before it makes its own.
const watchFiles = (): { files: StoreFiles; actions: Map<Moment, () => void> } => {
  const actions = new Map<Moment, () => void>();

  const act = (moment: Moment): void => {
    const action = actions.get(moment);

    actions.delete(moment);
    action?.();
  };

  const removeAfterWatcher: StoreFiles['rmSync'] = (path, options) => {
    if (String(path).endsWith('.lock')) {
      act('beforeFirstChange');
    }

    rmSync(path, options);
  };

  const linkAfterWatcher: StoreFiles['linkSync'] = (existingPath, newPath) => {
    act('beforeFirstChange');
    act('beforeLink');
    linkSync(existingPath, newPath);
  };

  const files = { ...storeFiles, rmSync: removeAfterWatcher, linkSync: linkAfterWatcher };

  return { files, actions };
};

const otherId = 'PR_kwDOWDyK-M6otHer';
const lockName = `${pullRequestId}.lock`;
const stateName = `${pullRequestId}.json`;

const snapshot: Snapshot = {
  head,
  baseHead,
  state: 'open',
  mergeState: 'BLOCKED',
  checks: [
    { name: 'Check', state: 'passed', appId: 15_368 },
    { name: 'Changeset required', state: 'missing' },
  ],
  botReviewIds: ['review-2', 'review-1'],
  activityIds: ['comment-1', 'review-1'],
};

const findEndedProcess = (): number => {
  const result = spawnSync(process.execPath, ['--version']);

  return result.pid;
};

describe('takeLock', () => {
  test('takes the lock, in a folder it makes, and names this process in it', () => {
    const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

    const lock = takeLock(folder, pullRequestId, storeFiles);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('refuses while the process that holds the lock runs, and leaves the lock', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    takeLock(folder, pullRequestId, storeFiles);

    const second = takeLock(folder, pullRequestId, storeFiles);

    expect(second).toEqual({ outcome: 'held', pid: process.pid });
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('refuses while a process of another user holds the lock', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), '1');

    expect(takeLock(folder, pullRequestId, storeFiles)).toEqual({ outcome: 'held', pid: 1 });
  });

  test('takes over the lock of a process that has ended', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(findEndedProcess()));

    const lock = takeLock(folder, pullRequestId, storeFiles);

    expect(lock.outcome).toBe('taken');
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test.each(['', 'watcher', '0', '-1', '12 34', '1.5', '2147483648', '99999999999999999999'])(
    "takes over a lock that holds '%s' in place of a process ID",
    (content) => {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, lockName), content);

      const lock = takeLock(folder, pullRequestId, storeFiles);

      expect(lock.outcome).toBe('taken');
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    },
  );

  test.each([
    { name: 'right after this one looked for a holder', moment: 'beforeFirstChange' },
    { name: 'right before this one makes its lock', moment: 'beforeLink' },
  ] as const)('refuses, and leaves the lock, when another watcher takes it $name', ({ moment }) => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const { files, actions } = watchFiles();

    actions.set(moment, () => {
      writeFileSync(join(folder, lockName), '1');
    });

    const lock = takeLock(folder, pullRequestId, files);

    expect(lock).toEqual({ outcome: 'held', pid: 1 });
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe('1');
  });

  test('takes the lock that another watcher took first when that watcher has ended', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const endedProcess = findEndedProcess();
    const { files, actions } = watchFiles();

    actions.set('beforeLink', () => {
      writeFileSync(join(folder, lockName), String(endedProcess));
    });

    const lock = takeLock(folder, pullRequestId, files);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('takes over the lock of an ended process that another watcher removes first', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(findEndedProcess()));

    const { files, actions } = watchFiles();

    actions.set('beforeFirstChange', () => {
      rmSync(join(folder, lockName));
    });

    const lock = takeLock(folder, pullRequestId, files);

    expect(lock.outcome).toBe('taken');
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('passes on a failure to read the lock, and changes nothing', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    mkdirSync(join(folder, lockName));

    expect(() => takeLock(folder, pullRequestId, storeFiles)).toThrow(/^EISDIR: /u);
    expect(readdirSync(folder)).toEqual([lockName]);
  });

  test('passes on a failure to make the lock, and leaves no file', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const failure = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const { files, actions } = watchFiles();

    actions.set('beforeLink', () => {
      throw failure;
    });

    expect(() => takeLock(folder, pullRequestId, files)).toThrow(failure);
    expect(readdirSync(folder)).toEqual([]);
  });

  test('releases without a failure a lock that goes away while it is released', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const { files, actions } = watchFiles();
    const lock = takeLock(folder, pullRequestId, files);

    if (lock.outcome !== 'taken') {
      throw new Error('the lock was not taken');
    }

    actions.set('beforeFirstChange', () => {
      rmSync(join(folder, lockName));
    });

    lock.release();

    expect(readdirSync(folder)).toEqual([]);
  });

  test('leaves a lock that another process holds when it is released', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lock = takeLock(folder, pullRequestId, storeFiles);
    writeFileSync(join(folder, lockName), '1');

    if (lock.outcome !== 'taken') {
      throw new Error('the lock was not taken');
    }

    lock.release();

    expect(readFileSync(join(folder, lockName), 'utf8')).toBe('1');
  });

  test('gives the lock back when it is released', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const first = takeLock(folder, pullRequestId, storeFiles);

    if (first.outcome !== 'taken') {
      throw new Error('the first lock was not taken');
    }

    first.release();

    expect(readdirSync(folder)).toEqual([]);
    expect(takeLock(folder, pullRequestId, storeFiles).outcome).toBe('taken');
  });

  test('releases a lock whose file is already gone without a failure', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lock = takeLock(folder, pullRequestId, storeFiles);
    rmSync(join(folder, lockName));

    if (lock.outcome !== 'taken') {
      throw new Error('the lock was not taken');
    }

    lock.release();

    expect(readdirSync(folder)).toEqual([]);
  });

  test('names the lock of an ID that holds a slash without a folder of its own', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    const lock = takeLock(folder, 'MDExOlB1bGxSZXF1ZXN0Mjc/OTk=', storeFiles);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual(['MDExOlB1bGxSZXF1ZXN0Mjc%2FOTk%3D.lock']);
  });

  test('locks each pull request on its own', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    takeLock(folder, pullRequestId, storeFiles);

    expect(takeLock(folder, otherId, storeFiles).outcome).toBe('taken');
  });
});

describe('saveSnapshot and loadSnapshot', () => {
  test('loads nothing when no snapshot was saved', () => {
    const folder = makeTemporaryFolder('fyr-wait-');

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toBeUndefined();
  });

  test('loads the snapshot that was saved for the pull request', () => {
    const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

    saveSnapshot(folder, pullRequestId, snapshot, storeFiles);
    saveSnapshot(folder, otherId, { ...snapshot, state: 'merged' }, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(snapshot);
    expect(readdirSync(folder)).toHaveLength(2);
    expect(existsSync(join(folder, stateName))).toBe(true);
  });

  test('replaces the snapshot that was saved before', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const later: Snapshot = { ...snapshot, state: 'closed', checks: [], activityIds: [] };

    saveSnapshot(folder, pullRequestId, snapshot, storeFiles);
    saveSnapshot(folder, pullRequestId, later, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(later);
    expect(readdirSync(folder)).toEqual([stateName]);
  });

  test('refuses a file that is not JSON and names it', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, stateName), '{"head":');

    expect(() => loadSnapshot(folder, pullRequestId, storeFiles)).toThrow(
      new Error(
        `the saved state in ${join(folder, stateName)} is not JSON; delete the file to start again`,
      ),
    );
  });

  test.each([
    { name: 'a value that is not an object', saved: [snapshot] },
    { name: 'nothing', saved: null },
    { name: 'a head that is not a string', saved: { ...snapshot, head: 42 } },
    { name: 'a base head that is not a string', saved: { ...snapshot, baseHead: 42 } },
    { name: 'a base head that is nothing', saved: { ...snapshot, baseHead: null } },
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
      name: 'a check whose app is not a number',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 'passed', appId: '15368' }] },
    },
    {
      name: 'a check whose app is nothing',
      saved: { ...snapshot, checks: [{ name: 'Check', state: 'passed', appId: null }] },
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

    expect(() => loadSnapshot(folder, pullRequestId, storeFiles)).toThrow(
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

      saveSnapshot(folder, pullRequestId, saved, storeFiles);

      expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(saved);
    },
  );

  test('loads a snapshot of a pull request whose base branch is gone', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const saved: Snapshot = { ...snapshot, baseHead: undefined };

    saveSnapshot(folder, pullRequestId, saved, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual(saved);
  });

  test.each(['open', 'merged', 'closed'] as const)('loads a pull request that is %s', (state) => {
    const folder = makeTemporaryFolder('fyr-wait-');

    saveSnapshot(folder, pullRequestId, { ...snapshot, state }, storeFiles);

    expect(loadSnapshot(folder, pullRequestId, storeFiles)).toEqual({ ...snapshot, state });
  });
});
