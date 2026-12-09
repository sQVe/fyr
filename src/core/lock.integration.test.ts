import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, Scope } from 'effect';
import { describe, expect } from 'vitest';

import { makeEndedProcessId } from '../../tests/endedProcess.ts';
import { takeLock } from '../../tests/lockFiles.ts';
import { removeLock, watchFiles, watchOnce, writeLock } from '../../tests/lockWatchFiles.ts';
import type { Action, Moment } from '../../tests/lockWatchFiles.ts';
import { pullRequestId } from '../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';

const lockName = `${pullRequestId}.lock`;

describe('Lock.take', () => {
  it.effect('takes over the lock of a process that has ended', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, lockName), String(makeEndedProcessId()));

      const lock = yield* takeLock(folder, pullRequestId);

      expect(lock.outcome).toBe('taken');
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('takes the lock that another watcher took first when that watcher has ended', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const endedProcess = String(makeEndedProcessId());
      const watched = watchOnce('beforeLink', writeLock(join(folder, lockName), endedProcess));

      const lock = yield* takeLock(folder, pullRequestId, watched);

      expect(lock.outcome).toBe('taken');
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect.each([
    { moment: 'beforeFirstChange', description: 'after the first taker reads it' },
    { moment: 'beforeStaleRemoval', description: 'as the first taker removes it' },
  ] as const)('gives a stale lock to only one taker $description', ({ moment }) =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const lockPath = join(folder, lockName);

      writeFileSync(lockPath, String(makeEndedProcessId()));

      // The competing lock stays taken until the test ends, as the lock of another process would.
      const scope = yield* Effect.scope;
      const competingOutcomes: string[] = [];

      const competingTake = takeLock(folder, pullRequestId).pipe(
        Effect.map((lock) => competingOutcomes.push(lock.outcome)),
        Effect.asVoid,
        Scope.provide(scope),
      );

      const first = yield* takeLock(folder, pullRequestId, watchOnce(moment, competingTake));

      expect([first.outcome, ...competingOutcomes].toSorted()).toEqual(['held', 'taken']);
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('takes over the lock of an ended process that another watcher removes first', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, lockName), String(makeEndedProcessId()));

      const staleRemovals: string[] = [];

      const recordStaleRemoval = Effect.sync(() => {
        staleRemovals.push(lockName);
      });

      const watched = watchFiles(
        new Map<Moment, Action>([
          ['beforeFirstChange', removeLock(join(folder, lockName))],
          ['beforeStaleRemoval', recordStaleRemoval],
        ]),
      );

      const lock = yield* takeLock(folder, pullRequestId, watched);

      expect(lock.outcome).toBe('taken');
      expect(staleRemovals).toEqual([]);
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('takes over when the stale lock disappears during removal', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const lockPath = join(folder, lockName);

      writeFileSync(lockPath, String(makeEndedProcessId()));

      const watched = watchOnce('beforeStaleRemoval', removeLock(lockPath));
      const lock = yield* takeLock(folder, pullRequestId, watched);

      expect(lock.outcome).toBe('taken');
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
    }),
  );
});
