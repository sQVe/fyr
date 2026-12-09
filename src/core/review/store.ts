import { join } from 'node:path';

import { Effect, FileSystem, Predicate, Schema } from 'effect';
import type { PlatformError } from 'effect';

import { findStateFolder } from '../git.ts';
import { describePlatformError } from '../platformError.ts';
import { findingsFile, reviewRecord, verdictsFile } from './record.ts';
import type { RequestedVerdicts, ReviewRecord } from './record.ts';

export class ReviewFileError extends Schema.TaggedError<
  ReviewFileError,
  { readonly brand: unique symbol }
>()('ReviewFileError', { message: Schema.String }) {}

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(reviewRecord));

const isNotFound = (error: PlatformError.PlatformError): boolean =>
  Predicate.isTagged(error.reason, 'NotFound');

export const reviewFolder = findStateFolder('reviews');

const reportExtension = '.md';

export const isReportName = (name: string): boolean => name.endsWith(reportExtension);

// The report's name is unique in the folder, so the record beside it takes the same name.
const findRecordFile = (folder: string, report: string): string =>
  join(folder, `${report.slice(0, -reportExtension.length)}.json`);

const describeUnreadable = (file: string, problem: string): ReviewFileError =>
  new ReviewFileError({ message: `the review record ${file} is unreadable: ${problem}` });

const decodeRecordText = Effect.fn('decodeRecordText')(function* (
  file: string,
  text: string,
): Effect.fn.Return<ReviewRecord, ReviewFileError> {
  return yield* decodeRecord(text).pipe(
    Effect.mapError((error) => describeUnreadable(file, error.message)),
  );
});

// A report without a record has no record file.
export const readRecord = Effect.fn('readRecord')(function* (
  folder: string,
  report: string,
): Effect.fn.Return<ReviewRecord | undefined, ReviewFileError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = findRecordFile(folder, report);

  const text = yield* fileSystem.readFileString(file).pipe(
    Effect.catchIf(isNotFound, () => Effect.undefined),
    Effect.mapError((error) => describeUnreadable(file, describePlatformError(error))),
  );

  if (text === undefined) {
    return undefined;
  }

  return yield* decodeRecordText(file, text);
});

const readRecordFile = Effect.fn('readRecordFile')(function* (
  file: string,
): Effect.fn.Return<ReviewRecord, ReviewFileError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  const text = yield* fileSystem
    .readFileString(file)
    .pipe(Effect.mapError((error) => describeUnreadable(file, describePlatformError(error))));

  return yield* decodeRecordText(file, text);
});

// The caller holds the lock of the record. The rename replaces the record whole, so a reader never
// sees a part of it.
export const writeRecord = Effect.fn('writeRecord')(function* (
  folder: string,
  record: ReviewRecord,
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = findRecordFile(folder, record.report);
  const partFile = `${file}.part`;
  const text = `${JSON.stringify(record, undefined, 2)}\n`;

  yield* fileSystem.writeFileString(partFile, text).pipe(
    Effect.andThen(fileSystem.rename(partFile, file)),
    Effect.onError(() => fileSystem.remove(partFile).pipe(Effect.ignore)),
  );
});

export const readAllRecords = Effect.fn('readAllRecords')(function* (
  folder: string,
): Effect.fn.Return<
  readonly ReviewRecord[],
  ReviewFileError | PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const names = yield* fileSystem.readDirectory(folder);
  const files = names.filter((name) => name.endsWith('.json')).map((name) => join(folder, name));

  return yield* Effect.forEach(files, readRecordFile);
});

// An input file is small and hand-written, so an unknown key is a typo, not an extension.
const inputOptions = { onExcessProperty: 'error' } as const;

const decodeFindings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(findingsFile),
  inputOptions,
);

const decodeVerdicts = Schema.decodeUnknownEffect(
  Schema.fromJsonString(verdictsFile),
  inputOptions,
);

const readInputFile = Effect.fn('readInputFile')(function* (
  kind: string,
  file: string,
): Effect.fn.Return<string, ReviewFileError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  return yield* fileSystem.readFileString(file).pipe(
    Effect.mapError(
      (error) =>
        new ReviewFileError({
          message: `the ${kind} file ${file} is unreadable: ${describePlatformError(error)}`,
        }),
    ),
  );
});

const describeInvalid = (kind: string, file: string, problem: string): ReviewFileError =>
  new ReviewFileError({ message: `the ${kind} file ${file} is invalid: ${problem}` });

export const readFindingsFile = Effect.fn('readFindingsFile')(function* (
  file: string,
): Effect.fn.Return<readonly string[], ReviewFileError, FileSystem.FileSystem> {
  const text = yield* readInputFile('findings', file);

  return yield* decodeFindings(text).pipe(
    Effect.mapError((error) => describeInvalid('findings', file, error.message)),
  );
});

export const readVerdictsFile = Effect.fn('readVerdictsFile')(function* (
  file: string,
): Effect.fn.Return<RequestedVerdicts, ReviewFileError, FileSystem.FileSystem> {
  const text = yield* readInputFile('verdicts', file);

  return yield* decodeVerdicts(text).pipe(
    Effect.mapError((error) => describeInvalid('verdicts', file, error.message)),
  );
});
