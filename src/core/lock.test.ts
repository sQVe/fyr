import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { pullRequestId } from '../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import { findPullRequestFile, takeLock } from './lock.ts';
import type { LockFiles } from './lock.ts';

type Moment = 'beforeFirstChange' | 'beforeLink' | 'beforeStaleRemoval';

// Files on which another watcher acts while `takeLock` runs: once for each moment, right before
// `takeLock` first changes a file, links its own lock, or removes a stale lock.
const watchFiles = (): { files: LockFiles; actions: Map<Moment, () => void> } => {
  const actions = new Map<Moment, () => void>();

  const act = (moment: Moment): void => {
    const action = actions.get(moment);

    actions.delete(moment);
    action?.();
  };

  const removeAfterWatcher: LockFiles['rmSync'] = (path, options) => {
    if (String(path).endsWith('.lock')) {
      act('beforeFirstChange');
      act('beforeStaleRemoval');
    }

    rmSync(path, options);
  };

  const writeAfterWatcher: LockFiles['writeFileSync'] = (path, data, options) => {
    act('beforeFirstChange');
    writeFileSync(path, data, options);
  };

  const linkAfterWatcher: LockFiles['linkSync'] = (existingPath, newPath) => {
    act('beforeLink');
    linkSync(existingPath, newPath);
  };

  const files = {
    ...storeFiles,
    rmSync: removeAfterWatcher,
    linkSync: linkAfterWatcher,
    writeFileSync: writeAfterWatcher,
  };

  return { files, actions };
};

const otherId = 'PR_kwDOWDyK-M6otHer';
const lockName = `${pullRequestId}.lock`;

const findEndedProcess = (): number => {
  const result = spawnSync(process.execPath, ['--version']);

  return result.pid;
};

describe('findPullRequestFile', () => {
  test('names a file in the folder for an ID that holds a slash', () => {
    expect(findPullRequestFile('/locks', 'MDExOlB1bGxSZXF1ZXN0Mjc/OTk=', '.json')).toBe(
      '/locks/MDExOlB1bGxSZXF1ZXN0Mjc%2FOTk%3D.json',
    );
  });
});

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

  test.each([
    { moment: 'beforeFirstChange', description: 'after the first taker reads it' },
    { moment: 'beforeStaleRemoval', description: 'as the first taker removes it' },
  ] as const)('gives a stale lock to only one taker $description', ({ moment }) => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lockPath = join(folder, lockName);

    writeFileSync(lockPath, String(findEndedProcess()));

    const { files, actions } = watchFiles();
    const competingOutcomes: string[] = [];

    actions.set(moment, () => {
      competingOutcomes.push(takeLock(folder, pullRequestId, storeFiles).outcome);
    });

    const first = takeLock(folder, pullRequestId, files);

    expect([first.outcome, ...competingOutcomes].toSorted()).toEqual(['held', 'taken']);
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
  });

  test('takes over the lock of an ended process that another watcher removes first', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(findEndedProcess()));

    const { files, actions } = watchFiles();
    const staleRemovals: string[] = [];

    actions.set('beforeFirstChange', () => {
      rmSync(join(folder, lockName));
    });

    actions.set('beforeStaleRemoval', () => {
      staleRemovals.push(lockName);
    });

    const lock = takeLock(folder, pullRequestId, files);

    expect(lock.outcome).toBe('taken');
    expect(staleRemovals).toEqual([]);
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('takes over when the stale lock disappears during removal', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const lockPath = join(folder, lockName);

    writeFileSync(lockPath, String(findEndedProcess()));

    const { files, actions } = watchFiles();

    actions.set('beforeStaleRemoval', () => {
      rmSync(lockPath);
    });

    const lock = takeLock(folder, pullRequestId, files);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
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
