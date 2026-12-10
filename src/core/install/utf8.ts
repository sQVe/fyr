import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

export const readUtf8Text = Effect.fn('readUtf8Text')(function* (
  path: string,
): Effect.fn.Return<string | undefined, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const bytes = yield* fileSystem.readFile(path);
  const text = Buffer.from(bytes).toString('utf8');

  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
});
