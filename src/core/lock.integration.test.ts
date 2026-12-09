import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { makeEndedProcessId } from '../../tests/endedProcess.ts';
import { watchFiles } from '../../tests/lockWatchFiles.ts';
import { pullRequestId } from '../../tests/pullRequestResponse.ts';
import { storeFiles } from '../../tests/storeFiles.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import { takeLock } from './lock.ts';

const lockName = `${pullRequestId}.lock`;

describe('takeLock', () => {
  test('takes over the lock of a process that has ended', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    writeFileSync(join(folder, lockName), String(makeEndedProcessId()));

    const lock = takeLock(folder, pullRequestId, storeFiles);

    expect(lock.outcome).toBe('taken');
    expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
  });

  test('takes the lock that another watcher took first when that watcher has ended', () => {
    const folder = makeTemporaryFolder('fyr-wait-');
    const endedProcess = makeEndedProcessId();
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

    writeFileSync(lockPath, String(makeEndedProcessId()));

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
    writeFileSync(join(folder, lockName), String(makeEndedProcessId()));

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

    writeFileSync(lockPath, String(makeEndedProcessId()));

    const { files, actions } = watchFiles();

    actions.set('beforeStaleRemoval', () => {
      rmSync(lockPath);
    });

    const lock = takeLock(folder, pullRequestId, files);

    expect(lock.outcome).toBe('taken');
    expect(readdirSync(folder)).toEqual([lockName]);
    expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
  });
});
