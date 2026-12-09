import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Deferred, Effect, Exit, Fiber, Latch, PlatformError, Predicate, Scope } from 'effect';
import { describe, expect, test } from 'vitest';

import { takeLock, withLockFiles } from '../../tests/lockFiles.ts';
import type { ChangeFiles } from '../../tests/lockFiles.ts';
import { removeLock, watchFiles, watchOnce, writeLock } from '../../tests/lockWatchFiles.ts';
import type { Action, Moment } from '../../tests/lockWatchFiles.ts';
import { pullRequestId } from '../../tests/pullRequestResponse.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import { findIdFile, Lock } from './lock.ts';
import type { LockOutcome } from './lock.ts';

// Files that write in two steps, as the system may: first they empty the file, then they fill it.
// Between the steps they record what the lock holds, when it exists.
const readLockMidWrite =
  (lockPath: string, seen: string[]): ChangeFiles =>
  (files) => ({
    ...files,
    writeFileString: (path, data, options) =>
      files.writeFileString(path, '', options).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (existsSync(lockPath)) {
              seen.push(readFileSync(lockPath, 'utf8'));
            }
          }),
        ),
        Effect.andThen(files.writeFileString(path, data, options)),
      ),
  });

const findRelease = (lock: LockOutcome): Action => {
  if (lock.outcome !== 'taken') {
    throw new Error('the lock was not taken');
  }

  return lock.release;
};

const otherId = 'PR_kwDOWDyK-M6otHer';
const lockName = `${pullRequestId}.lock`;

const permissionDenied = PlatformError.systemError({
  _tag: 'PermissionDenied',
  module: 'FileSystem',
  method: 'link',
  cause: Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
});

const failRemoval: ChangeFiles = (files) => ({
  ...files,
  remove: (path, options) =>
    path.endsWith('.lock') ? Effect.fail(permissionDenied) : files.remove(path, options),
});

const tooManyLinks = PlatformError.systemError({
  _tag: 'Unknown',
  module: 'FileSystem',
  method: 'link',
  description: 'the take linked too many times',
});

// Files on which process 1 makes the lock right before link number `linkNumber`, in place of the
// link to no file that stood there.
const holdBeforeLink =
  (lockPath: string, linkNumber: number): ChangeFiles =>
  (files) => {
    const links = { count: 0 };

    return {
      ...files,
      link: (existingPath, newPath) =>
        Effect.suspend(() => {
          links.count += 1;

          if (links.count === linkNumber) {
            rmSync(lockPath);
            writeFileSync(lockPath, '1');
          }

          return files.link(existingPath, newPath);
        }),
    };
  };

// Files that record the path of each write.
const recordWrites =
  (written: string[]): ChangeFiles =>
  (files) => ({
    ...files,
    writeFileString: (path, data, options) =>
      Effect.sync(() => written.push(path)).pipe(
        Effect.andThen(files.writeFileString(path, data, options)),
      ),
  });

// Fails each link past `limit`, so a take that would link forever ends.
const stopLinksAfter =
  (limit: number): ChangeFiles =>
  (files) => {
    const links = { count: 0 };

    return {
      ...files,
      link: (existingPath, newPath) =>
        Effect.suspend(() => {
          links.count += 1;

          return links.count > limit
            ? Effect.fail(tooManyLinks)
            : files.link(existingPath, newPath);
        }),
    };
  };

describe('findIdFile', () => {
  test('names a file in the folder for an ID that holds a slash', () => {
    expect(findIdFile('/locks', 'MDExOlB1bGxSZXF1ZXN0Mjc/OTk=', '.json')).toBe(
      '/locks/MDExOlB1bGxSZXF1ZXN0Mjc%2FOTk%3D.json',
    );
  });
});

describe('Lock.take', () => {
  it.effect('takes the lock, in a folder it makes, and names this process in it', () =>
    Effect.gen(function* () {
      const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr/pr-wait');

      const lock = yield* takeLock(folder, pullRequestId);

      expect(lock.outcome).toBe('taken');
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('refuses while the process that holds the lock runs, and leaves the lock', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      yield* takeLock(folder, pullRequestId);

      const second = yield* takeLock(folder, pullRequestId);

      expect(second).toEqual({ outcome: 'held', pid: process.pid });
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('refuses while a process of another user holds the lock', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, lockName), '1');

      expect(yield* takeLock(folder, pullRequestId)).toEqual({ outcome: 'held', pid: 1 });
    }),
  );

  it.effect.each([
    '',
    'watcher',
    '0',
    '-1',
    '12 34',
    '1.5',
    '2147483648',
    '99999999999999999999',
    '\uFEFF1',
  ])("takes over a lock that holds '%s' in place of a process ID", (content) =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      writeFileSync(join(folder, lockName), content);

      const lock = yield* takeLock(folder, pullRequestId);

      expect(lock.outcome).toBe('taken');
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect.each([
    { name: 'right after this one looked for a holder', moment: 'beforeFirstChange' },
    { name: 'right before this one makes its lock', moment: 'beforeLink' },
  ] as const)('refuses, and leaves the lock, when another watcher takes it $name', ({ moment }) =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const watched = watchOnce(moment, writeLock(join(folder, lockName), '1'));

      const lock = yield* takeLock(folder, pullRequestId, watched);

      expect(lock).toEqual({ outcome: 'held', pid: 1 });
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readFileSync(join(folder, lockName), 'utf8')).toBe('1');
    }),
  );

  it.effect('keeps the lock whole while another take of this process makes its own', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const lockPath = join(folder, lockName);
      const lockDuringWrites: string[] = [];
      const actions = new Map<Moment, Action>();
      const firstLinked = yield* Latch.make();
      const secondWritten = yield* Latch.make();
      const firstExit = yield* Deferred.make<Exit.Exit<LockOutcome, PlatformError.PlatformError>>();
      const openSecondWritten = Effect.asVoid(secondWritten.open);

      // The first take links its own file after the second looked for a holder, and removes that
      // file only after the second wrote its own.
      const pauseFirst = Effect.gen(function* () {
        actions.set('beforeLink', openSecondWritten);
        yield* firstLinked.open;
        yield* secondWritten.await;
      });

      const takeBoth = Effect.gen(function* () {
        const lock = yield* Effect.service(Lock);
        const scope = yield* Effect.scope;

        const firstTake = lock.take(folder, pullRequestId).pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.succeed(firstExit, exit)),
          Scope.provide(scope),
        );

        const startFirst = Effect.forkChild(firstTake).pipe(Effect.andThen(firstLinked.await));

        actions.set('beforeFirstChange', startFirst);
        actions.set('beforeOwnFileRemoval', pauseFirst);

        const second = yield* Effect.exit(lock.take(folder, pullRequestId));
        const first = yield* Deferred.await(firstExit);

        return [first, second];
      });

      const writeInSteps = readLockMidWrite(lockPath, lockDuringWrites);
      const changeFiles: ChangeFiles = (files) => watchFiles(actions)(writeInSteps(files));

      const exits = yield* takeBoth.pipe(
        withLockFiles(changeFiles),
        Effect.provide(NodeFileSystem.layer),
      );

      const outcomes = exits.map((exit) => Exit.map(exit, (lock) => lock.outcome));

      expect(lockDuringWrites).toEqual([String(process.pid)]);
      expect(outcomes).toStrictEqual([Exit.succeed('taken'), Exit.succeed('held')]);
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('passes on a failure to read the lock, and changes nothing', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      mkdirSync(join(folder, lockName));

      const failure = yield* Effect.flip(takeLock(folder, pullRequestId));
      const { cause } = failure.reason;
      const systemMessage = cause instanceof Error ? cause.message : undefined;

      expect(Predicate.isTagged(failure.reason, 'BadResource')).toBe(true);
      expect(systemMessage).toMatch(/^EISDIR: /u);
      expect(readdirSync(folder)).toEqual([lockName]);
    }),
  );

  it.effect('fails, and leaves the name, when the lock is a link to no file', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const missingFile = join(folder, 'missing');
      symlinkSync(missingFile, join(folder, lockName));

      const failure = yield* Effect.flip(takeLock(folder, pullRequestId, stopLinksAfter(100)));

      expect(Predicate.isTagged(failure.reason, 'AlreadyExists')).toBe(true);
      expect(readdirSync(folder)).toEqual([lockName]);
      expect(readlinkSync(join(folder, lockName))).toBe(missingFile);
    }),
  );

  it.effect('refuses when a live process makes the lock as the last link fails', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const lockPath = join(folder, lockName);
      symlinkSync(join(folder, 'missing'), lockPath);

      const outcome = yield* takeLock(folder, pullRequestId, holdBeforeLink(lockPath, 10));

      expect(outcome).toEqual({ outcome: 'held', pid: 1 });
      expect(readFileSync(lockPath, 'utf8')).toBe('1');
    }),
  );

  it.effect('writes its own file under a name of its own in each lock layer of the process', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const written: string[] = [];

      yield* Effect.scoped(takeLock(folder, pullRequestId, recordWrites(written)));
      yield* Effect.scoped(takeLock(folder, pullRequestId, recordWrites(written)));

      expect(written).toHaveLength(2);
      expect(new Set(written).size).toBe(2);
    }),
  );

  it.effect('passes on a failure to make the lock, and leaves no file', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const watched = watchOnce('beforeLink', Effect.fail(permissionDenied));

      const failure = yield* Effect.flip(takeLock(folder, pullRequestId, watched));

      expect(failure).toBe(permissionDenied);
      expect(readdirSync(folder)).toEqual([]);
    }),
  );

  it.effect('names the lock of an ID that holds a slash without a folder of its own', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      const lock = yield* takeLock(folder, 'MDExOlB1bGxSZXF1ZXN0Mjc/OTk=');

      expect(lock.outcome).toBe('taken');
      expect(readdirSync(folder)).toEqual(['MDExOlB1bGxSZXF1ZXN0Mjc%2FOTk%3D.lock']);
    }),
  );

  it.effect('locks each pull request on its own', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      yield* takeLock(folder, pullRequestId);

      expect((yield* takeLock(folder, otherId)).outcome).toBe('taken');
    }),
  );
});

describe('the release of a taken lock', () => {
  it.effect('releases without a failure a lock that goes away while it is released', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const actions = new Map<Moment, Action>();
      const lock = yield* takeLock(folder, pullRequestId, watchFiles(actions));

      actions.set('beforeFirstChange', removeLock(join(folder, lockName)));

      yield* findRelease(lock);

      expect(readdirSync(folder)).toEqual([]);
    }),
  );

  it.effect('gives the lock back when its release is interrupted', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const actions = new Map<Moment, Action>();
      const removing = yield* Latch.make();
      const removal = yield* Latch.make();

      const interruptRelease = Effect.gen(function* () {
        const lock = yield* takeLock(folder, pullRequestId, watchFiles(actions));

        actions.set('beforeFirstChange', Effect.andThen(removing.open, removal.await));

        const release = yield* Effect.forkChild(findRelease(lock));

        yield* removing.await;

        const interrupt = Fiber.interrupt(release);

        yield* Effect.forkChild(interrupt, { startImmediately: true });
        yield* removal.open;
        yield* Fiber.await(release);
      });

      yield* Effect.scoped(interruptRelease);

      expect(readdirSync(folder)).toEqual([]);
    }),
  );

  it.effect('leaves a lock that another process holds when it is released', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const lock = yield* takeLock(folder, pullRequestId);
      writeFileSync(join(folder, lockName), '1');

      yield* findRelease(lock);

      expect(readFileSync(join(folder, lockName), 'utf8')).toBe('1');
    }),
  );

  it.effect('gives the lock back when it is released', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const first = yield* takeLock(folder, pullRequestId);

      yield* findRelease(first);

      expect(readdirSync(folder)).toEqual([]);
      expect((yield* takeLock(folder, pullRequestId)).outcome).toBe('taken');
    }),
  );

  it.effect('releases a lock whose file is already gone without a failure', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const lock = yield* takeLock(folder, pullRequestId);
      rmSync(join(folder, lockName));

      yield* findRelease(lock);

      expect(readdirSync(folder)).toEqual([]);
    }),
  );

  it.effect('gives the lock back when its scope closes', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      yield* Effect.scoped(takeLock(folder, pullRequestId));

      expect(readdirSync(folder)).toEqual([]);
    }),
  );

  it.effect('leaves the lock of a later holder when the scope closes after a release', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      const releaseAndRetake = takeLock(folder, pullRequestId).pipe(
        Effect.flatMap(findRelease),
        Effect.andThen(writeLock(join(folder, lockName), String(process.pid))),
      );

      yield* Effect.scoped(releaseAndRetake);

      expect(readFileSync(join(folder, lockName), 'utf8')).toBe(String(process.pid));
    }),
  );

  it.effect('dies with the failed release when the scope closes and cannot release the lock', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');
      const holdLock = Effect.scoped(takeLock(folder, pullRequestId, failRemoval));

      const exit = yield* Effect.exit(holdLock);

      expect(exit).toStrictEqual(Exit.die(permissionDenied));
      expect(readdirSync(folder)).toEqual([lockName]);
    }),
  );

  it.effect('leaves the lock without a defect when the scope closes after a failed release', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-wait-');

      const releaseOnce = takeLock(folder, pullRequestId, failRemoval).pipe(
        Effect.flatMap((lock) => Effect.flip(findRelease(lock))),
      );

      const failure = yield* Effect.scoped(releaseOnce);

      expect(failure).toBe(permissionDenied);
      expect(readdirSync(folder)).toEqual([lockName]);
    }),
  );
});
