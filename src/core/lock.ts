import { join } from 'node:path';
import { pid } from 'node:process';

import { Context, Effect, FileSystem, Layer, Predicate, Ref } from 'effect';
import type { PlatformError, Scope } from 'effect';

import { isNotFound } from './platformError.ts';
import { processHasExited } from './process.ts';

// `release` lets go of the lock before the scope closes, and fails when it cannot. The scope then
// leaves the lock as `release` left it.
export type LockOutcome =
  | { outcome: 'taken'; release: Effect.Effect<void, PlatformError.PlatformError> }
  | { outcome: 'held'; pid: number };

export type TakenLock = Extract<LockOutcome, { outcome: 'taken' }>;

type FileLockOutcome = { outcome: 'taken' } | { outcome: 'held'; pid: number };

interface LockProcess {
  files: FileSystem.FileSystem;
  processId: number;
}

// Every lock layer of the process numbers its own files from this one count, so no two takes of
// the process write the same file.
const ownFileCount = Ref.makeUnsafe(0);

const processIdPattern = /^[1-9]\d*$/u;

// Node refuses to ask about a process ID past this one, so no process has a higher one.
const largestProcessId = 2_147_483_647;

// An ID can hold a slash, as a node ID of the older format does, and encoded it holds none.
export const findIdFile = (folder: string, id: string, extension: string): string =>
  join(folder, `${encodeURIComponent(id)}${extension}`);

const isAlreadyExisting = (error: PlatformError.PlatformError): boolean =>
  Predicate.isTagged(error.reason, 'AlreadyExists');

// The decoder keeps a leading byte order mark, so a lock that starts with one names no process.
const lockDecoder = new TextDecoder('utf-8', { ignoreBOM: true });

const readLock = (
  lockFile: string,
  { files }: LockProcess,
): Effect.Effect<string | undefined, PlatformError.PlatformError> =>
  files.readFile(lockFile).pipe(
    Effect.map((bytes) => lockDecoder.decode(bytes)),
    Effect.catchIf(isNotFound, () => Effect.undefined),
  );

// The process that the content of a lock names, when it still runs. A lock whose process has ended,
// or that names no process, has no holder.
const findHolder = (content: string): Effect.Effect<number | undefined> =>
  Effect.sync(() => {
    const holder = Number(content);
    const namesProcess = processIdPattern.test(content) && holder <= largestProcessId;

    return namesProcess && !processHasExited(holder) ? holder : undefined;
  });

// Makes the lock, and fails when one exists. A link either makes the whole lock or fails, so no
// reader sees a lock without its process ID, and no process replaces the lock of another. The linked
// file is the lock until its own name goes, so each take writes a file of its own name.
const makeLock = Effect.fn('makeLock')(function* (
  lockFile: string,
  lockProcess: LockProcess,
): Effect.fn.Return<void, PlatformError.PlatformError> {
  const { files, processId } = lockProcess;
  const ownFileNumber = yield* Ref.getAndUpdate(ownFileCount, (count) => count + 1);
  const ownFile = `${lockFile}.${processId}.${ownFileNumber}`;

  yield* files.writeFileString(ownFile, String(processId));

  const linked = yield* Effect.exit(files.link(ownFile, lockFile));

  yield* files.remove(ownFile);

  return yield* linked;
});

const releaseLock = Effect.fn('releaseLock')(function* (
  lockFile: string,
  lockProcess: LockProcess,
): Effect.fn.Return<void, PlatformError.PlatformError> {
  const content = yield* readLock(lockFile, lockProcess);

  if (content === String(lockProcess.processId)) {
    yield* lockProcess.files.remove(lockFile, { force: true });
  }
});

const removeStaleLock = Effect.fn('removeStaleLock')(function* (
  lockFile: string,
  lockProcess: LockProcess,
): Effect.fn.Return<void, PlatformError.PlatformError> {
  const content = yield* readLock(lockFile, lockProcess);
  const holder = content === undefined ? undefined : yield* findHolder(content);

  if (content !== undefined && holder === undefined) {
    yield* lockProcess.files.remove(lockFile, { force: true });
  }
});

const findLockHolder = (
  lockFile: string,
  lockProcess: LockProcess,
): Effect.Effect<number | undefined, PlatformError.PlatformError> =>
  readLock(lockFile, lockProcess).pipe(
    Effect.flatMap((content) => (content === undefined ? Effect.undefined : findHolder(content))),
  );

// A lock name that exists yet reads as no lock, such as a link to no file, fails every link. The
// take then stops after this many, with the failure of the last link.
const linkAttempts = 10;

const takeFileLock: (
  lockFile: string,
  lockProcess: LockProcess,
  attemptsLeft: number,
) => Effect.Effect<FileLockOutcome, PlatformError.PlatformError> = Effect.fn('takeFileLock')(
  function* (lockFile: string, lockProcess: LockProcess, attemptsLeft: number) {
    const content = yield* readLock(lockFile, lockProcess);
    const holder = content === undefined ? undefined : yield* findHolder(content);

    if (holder !== undefined) {
      return { outcome: 'held', pid: holder } as const;
    }

    if (content !== undefined) {
      // A competing taker can replace the stale file before recovery starts. Read it again while
      // holding the recovery lock, so another taker cannot replace it between the read and removal.
      const recoveryFile = `${lockFile}.recovery`;
      const recovery = yield* takeFileLock(recoveryFile, lockProcess, linkAttempts);

      if (recovery.outcome === 'held') {
        return recovery;
      }

      const removal = yield* Effect.exit(removeStaleLock(lockFile, lockProcess));

      yield* releaseLock(recoveryFile, lockProcess);
      yield* removal;
    }

    // Another process made the lock since the look above, so the next look finds its holder. After
    // the last attempt, a look that finds no holder ends the take with the failure of the link.
    const lookAgain = (error: PlatformError.PlatformError) =>
      attemptsLeft > 1
        ? takeFileLock(lockFile, lockProcess, attemptsLeft - 1)
        : findLockHolder(lockFile, lockProcess).pipe(
            Effect.flatMap((lastHolder) =>
              lastHolder === undefined
                ? Effect.fail(error)
                : Effect.succeed({ outcome: 'held', pid: lastHolder } as const),
            ),
          );

    return yield* makeLock(lockFile, lockProcess).pipe(
      Effect.as({ outcome: 'taken' } as const),
      Effect.catchIf(isAlreadyExisting, lookAgain),
    );
  },
);

// Releases the lock at most once, so a scope that closes after `release` failed leaves the lock. An
// interrupt waits for the release, because the scope skips a lock that a release has started.
const releaseOnce = (
  released: Ref.Ref<boolean>,
  lockFile: string,
  lockProcess: LockProcess,
): Effect.Effect<void, PlatformError.PlatformError> =>
  Ref.getAndSet(released, true).pipe(
    Effect.flatMap((wasReleased) =>
      wasReleased ? Effect.void : releaseLock(lockFile, lockProcess),
    ),
    Effect.uninterruptible,
  );

const takeLock = Effect.fn('takeLock')(function* (
  folder: string,
  id: string,
  lockProcess: LockProcess,
): Effect.fn.Return<LockOutcome, PlatformError.PlatformError> {
  const lockFile = findIdFile(folder, id, '.lock');

  yield* lockProcess.files.makeDirectory(folder, { recursive: true });

  const outcome = yield* takeFileLock(lockFile, lockProcess, linkAttempts);

  if (outcome.outcome === 'held') {
    return outcome;
  }

  const released = yield* Ref.make(false);

  return { outcome: 'taken', release: releaseOnce(released, lockFile, lockProcess) };
});

// A release that fails as the scope closes is a defect, because a finalizer has no error channel.
const releaseOnClose = (outcome: LockOutcome): Effect.Effect<void> =>
  outcome.outcome === 'taken' ? Effect.orDie(outcome.release) : Effect.void;

// One process at a time holds a lock, named by its folder and ID. The holder is a running process,
// so the lock of a process that has ended goes to the next taker.
export class Lock extends Context.Service<
  Lock,
  {
    // Takes the lock and holds it until the scope closes. Another running process may hold it. A
    // release that fails as the scope closes is a defect, raised after the scope's own result.
    readonly take: (
      folder: string,
      id: string,
    ) => Effect.Effect<LockOutcome, PlatformError.PlatformError, Scope.Scope>;
  }
>()('fyr/core/lock/Lock') {
  static readonly layer = Layer.effect(
    Lock,
    Effect.gen(function* () {
      const lockProcess = { files: yield* FileSystem.FileSystem, processId: pid };

      return Lock.of({
        take: (folder, id) =>
          Effect.acquireRelease(takeLock(folder, id, lockProcess), releaseOnClose),
      });
    }),
  );
}

// Takes the lock until the scope closes, and fails with `onHeld` while another running process holds
// it. The taken lock can be released before the scope closes.
export const holdLock = Effect.fn('holdLock')(function* <Failure>(
  folder: string,
  id: string,
  onHeld: (holder: number) => Failure,
): Effect.fn.Return<TakenLock, Failure | PlatformError.PlatformError, Lock | Scope.Scope> {
  const lock = yield* Lock;
  const outcome = yield* lock.take(folder, id);

  if (outcome.outcome === 'held') {
    return yield* Effect.fail(onHeld(outcome.pid));
  }

  return outcome;
});
