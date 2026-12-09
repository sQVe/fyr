import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';

import { Clock, Effect, FileSystem, Predicate, Schema } from 'effect';
import type { PlatformError } from 'effect';

import { Git, findStateFolder } from '../git.ts';
import type { GitCommandError } from '../git.ts';
import { describePlatformError } from '../platformError.ts';
import { findFutureStart, grantRecord, isGrantKind } from './record.ts';
import type { Grant, GrantKind } from './record.ts';

export class GrantConfigError extends Schema.TaggedError<
  GrantConfigError,
  { readonly brand: unique symbol }
>()('GrantConfigError', { message: Schema.String }) {}

export class GrantFileError extends Schema.TaggedError<
  GrantFileError,
  { readonly brand: unique symbol }
>()('GrantFileError', { message: Schema.String }) {}

const decodeGrant = Schema.decodeUnknownEffect(Schema.fromJsonString(grantRecord));

const isNotFound = (error: PlatformError.PlatformError): boolean =>
  Predicate.isTagged(error.reason, 'NotFound');

export const grantFolder = findStateFolder('grants');

// A branch name can hold a slash, and two names can differ only in letter case, which some file
// systems ignore. A digest of the name is a safe file name either way. The record keeps the name.
export const nameGrantFile = (branch: string): string =>
  createHash('sha256').update(branch).digest('hex');

const findGrantFile = (folder: string, branch: string): string =>
  join(folder, `${nameGrantFile(branch)}.json`);

// Unset allows no grant. git exits 1 when the key is unset. Only the config of the clone counts, so
// a global or system value never grants on a clone whose owner set nothing.
export const readCeiling = Effect.fn('readCeiling')(function* (): Effect.fn.Return<
  GrantKind | undefined,
  GitCommandError | GrantConfigError,
  Git
> {
  const git = yield* Git;

  const output = yield* git.run(['config', '--local', '--get', 'fyr.grant.max']).pipe(
    Effect.catchIf(
      (error) => error.exitStatus === 1,
      () => Effect.undefined,
    ),
  );

  if (output === undefined) {
    return undefined;
  }

  const value = output.replace(/\n$/u, '');

  if (!isGrantKind(value)) {
    return yield* new GrantConfigError({
      message: `git config fyr.grant.max is '${value}'; it must be full-stop or full-send`,
    });
  }

  return value;
});

const describeUnreadable = (file: string, problem: string): GrantFileError =>
  new GrantFileError({ message: `the grant ${file} is unreadable: ${problem}` });

// A copied or edited file can hold a record of another branch.
const readGrantRecord = Effect.fn('readGrantRecord')(function* (
  file: string,
): Effect.fn.Return<Grant | undefined, GrantFileError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  const text = yield* fileSystem.readFileString(file).pipe(
    Effect.catchIf(isNotFound, () => Effect.undefined),
    Effect.mapError((error) => describeUnreadable(file, describePlatformError(error))),
  );

  if (text === undefined) {
    return undefined;
  }

  const grant = yield* decodeGrant(text).pipe(
    Effect.mapError((error) => describeUnreadable(file, error.message)),
  );

  const isFileOfBranch = basename(file) === `${nameGrantFile(grant.branch)}.json`;

  if (!isFileOfBranch) {
    return yield* describeUnreadable(file, `it holds the grant of ${grant.branch}`);
  }

  return grant;
});

// A copied or edited file can also hold a start that the clock contradicts.
const readGrantFile = Effect.fn('readGrantFile')(function* (
  file: string,
): Effect.fn.Return<Grant | undefined, GrantFileError, FileSystem.FileSystem> {
  const grant = yield* readGrantRecord(file);

  if (grant === undefined) {
    return undefined;
  }

  const futureStart = findFutureStart(grant, yield* Clock.currentTimeMillis);

  if (futureStart !== undefined) {
    return yield* describeUnreadable(file, futureStart);
  }

  return grant;
});

export const readGrant = (
  folder: string,
  branch: string,
): Effect.Effect<Grant | undefined, GrantFileError, FileSystem.FileSystem> =>
  readGrantFile(findGrantFile(folder, branch));

// The holder of the token may end a grant whatever its start time, so a record that starts in the
// future can still be removed.
export const readGrantToEnd = (
  folder: string,
  branch: string,
): Effect.Effect<Grant | undefined, GrantFileError, FileSystem.FileSystem> =>
  readGrantRecord(findGrantFile(folder, branch));

export const readAllGrants = Effect.fn('readAllGrants')(function* (
  folder: string,
): Effect.fn.Return<Grant[], GrantFileError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  const names = yield* fileSystem.readDirectory(folder).pipe(
    Effect.catchIf(isNotFound, () => Effect.succeed([])),
    Effect.mapError(
      (error) =>
        new GrantFileError({
          message: `the grant folder ${folder} is unreadable: ${describePlatformError(error)}`,
        }),
    ),
  );

  const files = names.filter((name) => name.endsWith('.json')).map((name) => join(folder, name));
  const grants = yield* Effect.forEach(files, readGrantFile);

  return grants.filter((grant) => grant !== undefined);
});

// A record holds its token, so only the owner of the clone may read it. A folder that exists keeps
// its mode.
export const makeGrantFolder = Effect.fn('makeGrantFolder')(function* (
  folder: string,
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 });
});

// The caller makes the folder. The rename replaces the record whole, so a reader never sees a part
// of it, and the record keeps the mode of the part file.
export const writeGrant = Effect.fn('writeGrant')(function* (
  folder: string,
  grant: Grant,
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = findGrantFile(folder, grant.branch);
  const partFile = `${file}.${grant.token}.part`;
  const text = `${JSON.stringify(grant, undefined, 2)}\n`;

  // The part file holds the token, so a write that fails removes it when it can.
  yield* fileSystem.writeFileString(partFile, text, { mode: 0o600 }).pipe(
    Effect.andThen(fileSystem.rename(partFile, file)),
    Effect.onError(() => fileSystem.remove(partFile, { force: true }).pipe(Effect.ignore)),
  );
});

export const removeGrant = Effect.fn('removeGrant')(function* (
  folder: string,
  branch: string,
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  yield* fileSystem.remove(findGrantFile(folder, branch));
});
