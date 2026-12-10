import { dirname, join } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';
import { SecureRandom } from 'effect/crypto';

import { isNotFound } from './platformError.ts';

const partNameBytes = 16;

export const readTextIfPresent = Effect.fn('readTextIfPresent')(function* (
  file: string,
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem
    .readFileString(file)
    .pipe(Effect.catchIf(isNotFound, () => Effect.undefined));
});

// Writes `text` to a random part file in the same folder and renames it onto `file`, so a reader
// never sees a partial write and no planted link can redirect it. Removes the part file on failure.
export const writeWhole = Effect.fn('writeWhole')(function* (
  file: string,
  text: string,
  options?: { readonly mode?: number },
): Effect.fn.Return<
  void,
  PlatformError.PlatformError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const partName = Buffer.from(yield* random.randomBytes(partNameBytes)).toString('hex');
  const partFile = join(dirname(file), `${partName}.part`);

  yield* fileSystem.writeFileString(partFile, text, options).pipe(
    Effect.andThen(fileSystem.rename(partFile, file)),
    Effect.onError(() => fileSystem.remove(partFile, { force: true }).pipe(Effect.ignore)),
  );
});
