import { join } from 'node:path';

import { Effect, FileSystem, Result, Schema } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import type { Snapshot } from '../events.ts';

// The saved state of a watcher cannot be read. A watcher starts again only once the file is gone.
export class SavedStateError extends Schema.TaggedError<
  SavedStateError,
  { readonly brand: unique symbol }
>()('SavedStateError', { message: Schema.String }) {}

const savedCheck = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(['passed', 'failed', 'pending', 'skipped', 'neutral', 'missing']),
  appId: Schema.optionalKey(Schema.Finite),
});

const savedSnapshot = Schema.Struct({
  head: Schema.String,
  baseHead: Schema.optionalKey(Schema.String),
  state: Schema.Literals(['open', 'merged', 'closed']),
  mergeState: Schema.String,
  checks: Schema.Array(savedCheck),
  botReviewIds: Schema.Array(Schema.String),
  activityIds: Schema.Array(Schema.String),
});

const decodeSnapshot = Schema.decodeUnknownResult(savedSnapshot);

// The node ID of a pull request names it across repositories and renames. An ID of the older
// format can hold a slash, and encoded it holds none.
const findStateFile = (folder: string, id: string): string =>
  join(folder, `${encodeURIComponent(id)}.json`);

const parseJson = (text: string, stateFile: string): Result.Result<unknown, SavedStateError> =>
  Result.try({
    try: (): unknown => JSON.parse(text),
    catch: () =>
      new SavedStateError({
        message: `the saved state in ${stateFile} is not JSON; delete the file to start again`,
      }),
  });

const parseSnapshot = (text: string, stateFile: string): Result.Result<Snapshot, SavedStateError> =>
  Result.gen(function* () {
    const value = yield* parseJson(text, stateFile);

    const saved = yield* Result.mapError(
      decodeSnapshot(value),
      () =>
        new SavedStateError({
          message:
            `the saved state in ${stateFile} is not a snapshot of a pull request; ` +
            'delete the file to start again',
        }),
    );

    return {
      ...saved,
      baseHead: saved.baseHead,
      checks: saved.checks.map((check) => ({ ...check })),
      botReviewIds: [...saved.botReviewIds],
      activityIds: [...saved.activityIds],
    };
  });

export const loadSnapshot = Effect.fn('loadSnapshot')(function* (
  folder: string,
  id: string,
): Effect.fn.Return<Snapshot | undefined, SavedStateError | PlatformError, FileSystem.FileSystem> {
  const files = yield* FileSystem.FileSystem;
  const stateFile = findStateFile(folder, id);

  const text = yield* files
    .readFileString(stateFile)
    .pipe(Effect.catchReason('PlatformError', 'NotFound', () => Effect.undefined));

  if (text === undefined) {
    return undefined;
  }

  return yield* Effect.fromResult(parseSnapshot(text, stateFile));
});

// A rename replaces the file in one step, so a watcher that stops here leaves the earlier state.
export const saveSnapshot = Effect.fn('saveSnapshot')(function* (
  folder: string,
  id: string,
  snapshot: Snapshot,
): Effect.fn.Return<void, PlatformError, FileSystem.FileSystem> {
  const files = yield* FileSystem.FileSystem;
  const stateFile = findStateFile(folder, id);
  const temporaryFile = `${stateFile}.${process.pid}`;

  yield* files.makeDirectory(folder, { recursive: true });
  yield* files.writeFileString(temporaryFile, JSON.stringify(snapshot));
  yield* files.rename(temporaryFile, stateFile);
});
