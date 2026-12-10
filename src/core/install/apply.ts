import { basename, dirname, join } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

import { lstatIfPresent, resolveRealPath, statIfPresent } from './paths.ts';
import { InstallError } from './plan.ts';
import type { InstallAction, InstallPlan } from './plan.ts';
import { readUtf8Text } from './utf8.ts';

const permissionBits = 0o7777;

const changedAfterPlan = (path: string): InstallError =>
  new InstallError({ message: `${path} changed after the plan; run fyr install again` });

// The temporary file lives in a fresh private folder, so nothing planted beside the destination can
// redirect the write.
const replaceFileText: (
  path: string,
  text: string,
) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> = Effect.fn(
  'replaceFileText',
)(function* (path: string, text: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* statIfPresent(path);

  const temporaryFolder = yield* fileSystem.makeTempDirectoryScoped({
    directory: dirname(path),
    prefix: '.fyr-install-',
  });

  const temporaryPath = join(temporaryFolder, basename(path));

  yield* fileSystem.writeFileString(temporaryPath, text);

  if (info !== undefined) {
    yield* fileSystem.chmod(temporaryPath, info.mode & permissionBits);
  }

  yield* fileSystem.rename(temporaryPath, path);
}, Effect.scoped);

// Atomically swaps an existing symlink via a private temp folder, so `rename` fails with EISDIR if
// a directory replaced the link and never leaves a missing-link gap.
const replaceLink: (
  path: string,
  target: string,
) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> = Effect.fn(
  'replaceLink',
)(function* (path: string, target: string) {
  const fileSystem = yield* FileSystem.FileSystem;

  const temporaryFolder = yield* fileSystem.makeTempDirectoryScoped({
    directory: dirname(path),
    prefix: '.fyr-install-',
  });

  const temporaryPath = join(temporaryFolder, basename(path));

  yield* fileSystem.symlink(target, temporaryPath);
  yield* fileSystem.rename(temporaryPath, path);
}, Effect.scoped);

const readLinkText = Effect.fn('readLinkText')(function* (
  path: string,
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const info = yield* lstatIfPresent(path);

  if (info?.type !== 'SymbolicLink') {
    return undefined;
  }

  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.readLink(path);
});

const hasPreviousText = Effect.fn('hasPreviousText')(function* (
  path: string,
  previousText: string | undefined,
): Effect.fn.Return<boolean, PlatformError.PlatformError, FileSystem.FileSystem> {
  const info = yield* lstatIfPresent(path);

  if (previousText === undefined) {
    return info === undefined;
  }

  return info?.type === 'File' && (yield* readUtf8Text(path)) === previousText;
});

const isUnchangedSincePlan = Effect.fn('isUnchangedSincePlan')(function* (
  action: InstallAction,
): Effect.fn.Return<boolean, PlatformError.PlatformError, FileSystem.FileSystem> {
  if (action.kind === 'link') {
    return (yield* lstatIfPresent(action.path)) === undefined;
  }

  if (action.kind !== 'writeBlock') {
    return (yield* readLinkText(action.path)) === action.previousTarget;
  }

  const sameDestination = (yield* resolveRealPath(action.path)) === action.destination;

  return sameDestination && (yield* hasPreviousText(action.destination, action.previousText));
});

const applyAction = Effect.fn('applyAction')(function* (
  action: InstallAction,
): Effect.fn.Return<void, PlatformError.PlatformError | InstallError, FileSystem.FileSystem> {
  if (action.kind === 'writeBlock') {
    yield* replaceFileText(action.destination, action.text);

    return undefined;
  }

  if (action.kind === 'relink') {
    yield* replaceLink(action.path, action.target);

    return undefined;
  }

  const fileSystem = yield* FileSystem.FileSystem;

  if (action.kind === 'remove') {
    const info = yield* lstatIfPresent(action.path);

    if (info?.type !== 'SymbolicLink') {
      return yield* changedAfterPlan(action.path);
    }

    yield* fileSystem.remove(action.path);

    return undefined;
  }

  yield* fileSystem.makeDirectory(dirname(action.path), { recursive: true });
  yield* fileSystem.symlink(action.target, action.path);

  return undefined;
});

export const applyInstall = Effect.fn('applyInstall')(function* (
  plan: InstallPlan,
): Effect.fn.Return<void, PlatformError.PlatformError | InstallError, FileSystem.FileSystem> {
  if (plan.conflicts.length > 0) {
    return yield* new InstallError({ message: 'fyr install cannot apply a plan with conflicts' });
  }

  for (const action of plan.actions) {
    if (!(yield* isUnchangedSincePlan(action))) {
      return yield* changedAfterPlan(action.path);
    }
  }

  for (const action of plan.actions) {
    yield* applyAction(action);
  }

  return undefined;
});
