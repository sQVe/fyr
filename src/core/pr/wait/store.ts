import { Effect, FileSystem, Predicate, Result, Schema } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import { findIdFile } from '../../lock.ts';
import type { Snapshot } from '../events.ts';

// The saved state of a watcher cannot be read. A watcher starts again only once the file is gone.
export class SavedStateError extends Schema.TaggedError<
  SavedStateError,
  { readonly brand: unique symbol }
>()('SavedStateError', { message: Schema.String }) {}

const snapshotVersion = 1;

const savedCheck = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(['passed', 'failed', 'pending', 'skipped', 'neutral', 'missing']),
  appId: Schema.optionalKey(Schema.Finite),
});

const savedSnapshot = Schema.Struct({
  version: Schema.Literal(snapshotVersion),
  head: Schema.String,
  baseHead: Schema.optionalKey(Schema.String),
  state: Schema.Literals(['open', 'merged', 'closed']),
  mergeState: Schema.String,
  checks: Schema.Array(savedCheck),
  botReviewIds: Schema.Array(Schema.String),
  activityIds: Schema.Array(Schema.String),
});

const decodeSnapshot = Schema.decodeUnknownResult(savedSnapshot, { onExcessProperty: 'error' });

const findStateFile = (folder: string, id: string): string => findIdFile(folder, id, '.json');

const parseJson = (text: string, stateFile: string): Result.Result<unknown, SavedStateError> =>
  Result.try({
    try: (): unknown => JSON.parse(text),
    catch: () =>
      new SavedStateError({
        message: `the saved state in ${stateFile} is not JSON; delete the file to start again`,
      }),
  });

const findVersionProblem = (value: unknown): string | undefined => {
  if (!Predicate.isObject(value)) {
    return undefined;
  }

  if (!('version' in value)) {
    return 'has no version';
  }

  if (value.version !== snapshotVersion) {
    const found =
      typeof value.version === 'number'
        ? `the version ${value.version}`
        : 'a version that is not a number';

    return `has ${found}, and this fyr reads only version ${snapshotVersion}`;
  }

  return undefined;
};

// fyr reads no snapshot of another format, so a watcher of that file starts over.
const checkVersion = (
  value: unknown,
  stateFile: string,
): Result.Result<unknown, SavedStateError> => {
  const problem = findVersionProblem(value);

  if (problem === undefined) {
    return Result.succeed(value);
  }

  return Result.fail(
    new SavedStateError({
      message: `the saved state in ${stateFile} ${problem}; delete the file and run the same fyr pr wait command again`,
    }),
  );
};

const parseSnapshot = (text: string, stateFile: string): Result.Result<Snapshot, SavedStateError> =>
  Result.gen(function* () {
    const value = yield* parseJson(text, stateFile);

    yield* checkVersion(value, stateFile);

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
      head: saved.head,
      baseHead: saved.baseHead,
      state: saved.state,
      mergeState: saved.mergeState,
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

  yield* files.writeFileString(
    temporaryFile,
    JSON.stringify({ version: snapshotVersion, ...snapshot }),
  );

  yield* files.rename(temporaryFile, stateFile);
});
