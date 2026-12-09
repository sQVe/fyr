import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, FileSystem, Layer, PlatformError } from 'effect';
import type { Scope } from 'effect';

import { Lock } from '../src/core/lock.ts';
import type { LockOutcome } from '../src/core/lock.ts';

export type ChangeFiles = (files: FileSystem.FileSystem) => FileSystem.FileSystem;

// A failure of the system, whose message Node would give, as `EACCES: permission denied`.
export const failFileCall = (
  method: string,
  path: string,
  message: string,
): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: 'Unknown',
    module: 'FileSystem',
    method,
    pathOrDescriptor: path,
    cause: new Error(message),
  });

// Files whose removal of a lock fails with `message`, as when the disk goes away after the write.
export const failLockRemoval =
  (message: string): ChangeFiles =>
  (files) => ({
    ...files,
    remove: (path, options) =>
      path.endsWith('.lock')
        ? Effect.fail(failFileCall('remove', path, message))
        : files.remove(path, options),
  });

// Runs `effect` with a lock on the files that `changeFiles` makes of the real ones. The other file
// calls of `effect` reach the same files. The layer is fresh, because a lock that an outer layer
// already made holds the files from before the change.
export const withLockFiles =
  (changeFiles: ChangeFiles) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value, Failure, Exclude<Services, Lock> | FileSystem.FileSystem> =>
    effect.pipe(
      Effect.provide(Layer.fresh(Lock.layer)),
      Effect.updateService(FileSystem.FileSystem, changeFiles),
    );

// Takes the lock through the real files, changed by `changeFiles`. Each take makes its own lock, as
// another process would.
export const takeLock = (
  folder: string,
  id: string,
  changeFiles: ChangeFiles = (files) => files,
): Effect.Effect<LockOutcome, PlatformError.PlatformError, Scope.Scope> =>
  Effect.service(Lock).pipe(
    Effect.flatMap((lock) => lock.take(folder, id)),
    withLockFiles(changeFiles),
    Effect.provide(NodeFileSystem.layer),
  );
