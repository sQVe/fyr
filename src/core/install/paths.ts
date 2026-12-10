import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

import { isNotFound } from '../platformError.ts';

export type ExistingEntry =
  | { kind: 'missing' }
  | { kind: 'link'; written: string; target: string; exists: boolean }
  | { kind: 'folder' }
  | { kind: 'file' };

export const listEntryNames = Effect.fn('listEntryNames')(function* (
  folder: string,
): Effect.fn.Return<string[], PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem
    .readDirectory(folder)
    .pipe(Effect.catchIf(isNotFound, () => Effect.succeed<string[]>([])));
});

// For ownership checks, pass normalized paths and a non-root folder with no trailing separator.
export const isInside = (path: string, folder: string): boolean =>
  path.startsWith(`${folder}${sep}`);

const hasErrorCode = (error: PlatformError.PlatformError, code: string): boolean =>
  error.cause instanceof Error && 'code' in error.cause && error.cause.code === code;

export const isMissingPath = (error: PlatformError.PlatformError): boolean =>
  isNotFound(error) || hasErrorCode(error, 'ENOTDIR');

export const isLoopError = (error: PlatformError.PlatformError): boolean =>
  hasErrorCode(error, 'ELOOP');

const splitSegments = (path: string): string[] =>
  path.split(sep).filter((part) => part !== '' && part !== '.');

const maxSymlinkHops = 40;

// Follows each symlink segment before applying `..`, matching POSIX `realpath(3)`.
// `@effect/platform-node`'s `realPath` uses Node's JS `fs.realpath` on non-Windows, which
// collapses `..` lexically before following symlinked segments.
const resolveExistingRealPath = Effect.fn('resolveExistingRealPath')(function* (
  path: string,
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const absolute = resolve(path);
  const { root } = parse(absolute);
  let current = root;
  const pending = splitSegments(absolute.slice(root.length));
  let linksFollowed = 0;

  while (pending.length > 0) {
    const segment = pending.shift();

    if (segment === undefined) {
      continue;
    }

    if (segment === '..') {
      current = dirname(current);

      continue;
    }

    const next = join(current, segment);
    const info = yield* fileSystem.lstat(next);

    if (info.type !== 'SymbolicLink') {
      current = next;

      continue;
    }

    linksFollowed += 1;

    if (linksFollowed > maxSymlinkHops) {
      return yield* fileSystem.realPath(path);
    }

    const target = yield* fileSystem.readLink(next);

    if (isAbsolute(target)) {
      const targetRoot = parse(target).root;

      current = targetRoot;
      pending.unshift(...splitSegments(target.slice(targetRoot.length)));
    } else {
      pending.unshift(...splitSegments(target));
    }
  }

  return current;
});

export const statIfPresent = Effect.fn('statIfPresent')(function* (
  path: string,
): Effect.fn.Return<
  FileSystem.File.Info | undefined,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.stat(path).pipe(Effect.catchIf(isMissingPath, () => Effect.undefined));
});

export const lstatIfPresent = Effect.fn('lstatIfPresent')(function* (
  path: string,
): Effect.fn.Return<
  FileSystem.File.Info | undefined,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.lstat(path).pipe(Effect.catchIf(isMissingPath, () => Effect.undefined));
});

export const followPath = Effect.fn('followPath')(function* (
  path: string,
): Effect.fn.Return<
  FileSystem.File.Info | 'missing' | 'loop',
  PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.stat(path).pipe(
    Effect.catchIf(isMissingPath, () => Effect.succeed('missing' as const)),
    Effect.catchIf(isLoopError, () => Effect.succeed('loop' as const)),
  );
});

export const isFolder = Effect.fn('isFolder')(function* (
  path: string,
): Effect.fn.Return<boolean, PlatformError.PlatformError, FileSystem.FileSystem> {
  const info = yield* followPath(path);

  return typeof info !== 'string' && info.type === 'Directory';
});

const readLinkTarget = Effect.fn('readLinkTarget')(function* (
  path: string,
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const parent = yield* resolveExistingRealPath(dirname(path));
  const link = yield* fileSystem.readLink(path);

  return resolve(parent, link);
});

export const readEntry = Effect.fn('readEntry')(function* (
  path: string,
): Effect.fn.Return<ExistingEntry, PlatformError.PlatformError, FileSystem.FileSystem> {
  const info = yield* lstatIfPresent(path);

  if (info === undefined) {
    return { kind: 'missing' };
  }

  if (info.type !== 'SymbolicLink') {
    return info.type === 'Directory' ? { kind: 'folder' } : { kind: 'file' };
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const followed = yield* followPath(path);
  const exists = typeof followed !== 'string';
  const target = exists ? yield* resolveExistingRealPath(path) : yield* readLinkTarget(path);
  const written = yield* fileSystem.readLink(path);

  return { kind: 'link', written, target, exists };
});

const findNearestAncestor = Effect.fn('findNearestAncestor')(function* (
  path: string,
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem> {
  let ancestor = dirname(path);

  while ((yield* lstatIfPresent(ancestor)) === undefined) {
    const parent = dirname(ancestor);

    if (parent === ancestor) {
      return ancestor;
    }

    ancestor = parent;
  }

  return ancestor;
});

const findAncestorProblem = Effect.fn('findAncestorProblem')(function* (
  path: string,
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const ancestor = yield* findNearestAncestor(path);
  const info = yield* followPath(ancestor);

  if (info === 'loop') {
    return `${ancestor} is a link that loops`;
  }

  if (info === 'missing') {
    const target = yield* readLinkTarget(ancestor);

    return `${ancestor} is a link to ${target}, which does not exist`;
  }

  return info.type === 'Directory' ? undefined : `${ancestor} is a file where fyr needs a folder`;
});

const describeKind = (info: FileSystem.File.Info): string => {
  if (info.type === 'Directory') {
    return 'folder';
  }

  return info.type === 'File' ? 'file' : 'special file';
};

export const findPathKindProblem = Effect.fn('findPathKindProblem')(function* (
  path: string,
  needed: 'folder' | 'file',
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const ancestorProblem = yield* findAncestorProblem(path);

  if (ancestorProblem !== undefined) {
    return ancestorProblem;
  }

  const info = yield* followPath(path);

  if (info === 'loop') {
    return 'a link that loops';
  }

  if (info === 'missing') {
    const entry = yield* readEntry(path);

    return entry.kind === 'link' ? `a link to ${entry.target}, which does not exist` : undefined;
  }

  const kind = describeKind(info);

  return kind === needed ? undefined : `a ${kind} where fyr needs a ${needed}`;
});

// A path that does not exist yet resolves through its nearest existing parent, so two paths that
// will name one file share a key before either exists.
export const resolveRealPath = Effect.fn('resolveRealPath')(function* (
  path: string,
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem> {
  const info = yield* followPath(path);

  if (typeof info !== 'string') {
    return yield* resolveExistingRealPath(path);
  }

  const parent = dirname(path);

  if (parent === path) {
    return path;
  }

  const resolvedParent = yield* resolveRealPath(parent);

  return join(resolvedParent, basename(path));
});
