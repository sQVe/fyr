import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { Effect, FileSystem, Predicate, Schema } from 'effect';
import type { PlatformError, Scope } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import { findStateFolder } from '../git.ts';
import type { Git, GitCommandError } from '../git.ts';
import { holdLock } from '../lock.ts';
import type { Lock } from '../lock.ts';
import { isNotFound } from '../platformError.ts';
import { readTextIfPresent, writeWhole } from '../stateFile.ts';
import { findingsFile, readsWholeRange, reviewRecord, verdictsFile } from './record.ts';
import type { Finding, RequestedVerdicts, ReviewRecord } from './record.ts';
import { escapeRawLineBreaks, quote } from './refusal.ts';
import type { ReviewRefusedError } from './refusal.ts';
import { readReportRange } from './report.ts';

// `records` runs from the record the walk started at back along `previous`. A walk that ends in a
// `gap` or a `loop` stops at `previous`, the name that the last record holds: no record has it, its
// record ends at another commit than the `from` of the last record, or the walk saw it before. A
// whole-range round names the round before it for its findings only, so that one can end anywhere.
export type Chain =
  | { records: readonly [ReviewRecord, ...ReviewRecord[]]; end: 'root' }
  | { records: readonly [ReviewRecord, ...ReviewRecord[]]; end: 'gap' | 'loop'; previous: string };

export type ReviewError =
  | GitCommandError
  | ReviewFileError
  | ReviewLockError
  | ReviewRefusedError
  | PlatformError.PlatformError;

export type ReviewServices = Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom;

type InputRead<Value> = Effect.Effect<
  Value,
  ReviewFileError | PlatformError.PlatformError,
  FileSystem.FileSystem
>;

export class ReviewFileError extends Schema.TaggedError<
  ReviewFileError,
  { readonly brand: unique symbol }
>()('ReviewFileError', { message: Schema.String }) {}

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(reviewRecord));

export const reviewFolder = findStateFolder('reviews');

const reportExtension = '.md';

const recordExtension = '.json';

// The report's name is unique in the folder, so the record beside it takes the same name.
const findRecordFile = (folder: string, report: string): string =>
  join(folder, `${report.slice(0, -reportExtension.length)}${recordExtension}`);

// A report name can fill the 255 bytes of a file name, and the lock module adds to the name it
// takes, so the lock of a record takes a digest of its report name.
export const nameRecordLock = (report: string): string =>
  createHash('sha256').update(report).digest('hex');

// A copied record can hold a report name with a line break that JSON leaves raw.
const describeUnreadable = (file: string, problem: string): ReviewFileError =>
  new ReviewFileError({
    message: `the review record ${file} is unreadable: ${escapeRawLineBreaks(problem)}`,
  });

const keyEndPattern = /\s*:/uy;

// `start` is the index of a string's opening quote in valid JSON.
const findStringEnd = (text: string, start: number): number => {
  let index = start + 1;

  while (text[index] !== '"') {
    index += text[index] === '\\' ? 2 : 1;
  }

  return index;
};

const isKeyEnd = (text: string, index: number): boolean => {
  keyEndPattern.lastIndex = index;

  return keyEndPattern.test(text);
};

// `keys` holds the keys of the object around the string from `start` to `end`, or is undefined in
// an array. Returns the string when it is a key that `keys` holds already.
const addKey = (
  keys: Set<string> | undefined,
  text: string,
  start: number,
  end: number,
): string | undefined => {
  if (keys === undefined || !isKeyEnd(text, end + 1)) {
    return undefined;
  }

  const key = String(JSON.parse(text.slice(start, end + 1)));

  if (keys.has(key)) {
    return key;
  }

  keys.add(key);

  return undefined;
};

// `JSON.parse` keeps the last of two equal keys, so this scan of valid JSON finds the first key that
// an object holds twice. In valid JSON, only a key is followed by a colon.
const findRepeatedKey = (text: string): string | undefined => {
  const containers: (Set<string> | undefined)[] = [];
  let index = 0;

  while (index < text.length) {
    const character = text[index];

    if (character === '"') {
      const end = findStringEnd(text, index);
      const repeatedKey = addKey(containers.at(-1), text, index, end);

      if (repeatedKey !== undefined) {
        return repeatedKey;
      }

      index = end;
    } else if (character === '{') {
      containers.push(new Set());
    } else if (character === '[') {
      containers.push(undefined);
    } else if (character === '}' || character === ']') {
      containers.pop();
    }

    index += 1;
  }

  return undefined;
};

// A report without a record has no record file. A copied or edited file can hold the record of
// another report.
export const readRecord = Effect.fn('readRecord')(function* (
  folder: string,
  report: string,
): Effect.fn.Return<
  ReviewRecord | undefined,
  ReviewFileError | PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const file = findRecordFile(folder, report);
  const text = yield* readTextIfPresent(file);

  if (text === undefined) {
    return undefined;
  }

  const record = yield* decodeRecord(text).pipe(
    Effect.mapError((error) => describeUnreadable(file, error.message)),
  );

  const repeatedKey = findRepeatedKey(text);

  if (repeatedKey !== undefined) {
    return yield* describeUnreadable(file, `it holds the key ${quote(repeatedKey)} twice`);
  }

  if (record.report !== report) {
    return yield* describeUnreadable(file, `it holds the record of ${quote(record.report)}`);
  }

  return record;
});

class ReviewLockError extends Schema.TaggedError<
  ReviewLockError,
  { readonly brand: unique symbol }
>()('ReviewLockError', { message: Schema.String }) {}

// Holds the lock of the record until the scope closes.
export const holdRecordLock = (
  folder: string,
  report: string,
): Effect.Effect<
  void,
  ReviewLockError | PlatformError.PlatformError,
  FileSystem.FileSystem | Lock | Scope.Scope
> =>
  holdLock(
    folder,
    nameRecordLock(report),
    (holder) =>
      new ReviewLockError({
        message: `process ${String(holder)} holds the lock of the review record of ${quote(report)}`,
      }),
  );

export const walkChain = Effect.fn('walkChain')(function* (
  folder: string,
  record: ReviewRecord,
): Effect.fn.Return<Chain, ReviewFileError | PlatformError.PlatformError, FileSystem.FileSystem> {
  const records: [ReviewRecord, ...ReviewRecord[]] = [record];
  const walked = new Set([record.report]);
  let current = record;

  while (current.previous !== null) {
    if (walked.has(current.previous)) {
      return { records, end: 'loop', previous: current.previous };
    }

    const previous = yield* readRecord(folder, current.previous);

    const isJoined = readsWholeRange(current) || previous?.head === current.from;

    // A round continues the round whose head it read from, so a record that ends elsewhere leaves
    // the commits between unreviewed.
    if (previous === undefined || !isJoined) {
      return { records, end: 'gap', previous: current.previous };
    }

    records.push(previous);
    walked.add(previous.report);
    current = previous;
  }

  return { records, end: 'root' };
});

// The caller holds the lock of the record.
export const writeRecord = Effect.fn('writeRecord')(function* (
  folder: string,
  record: ReviewRecord,
): Effect.fn.Return<
  void,
  PlatformError.PlatformError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> {
  const file = findRecordFile(folder, record.report);
  const text = `${JSON.stringify(record, undefined, 2)}\n`;

  yield* writeWhole(file, text);
});

const isFile = Effect.fn('isFile')(function* (
  path: string,
): Effect.fn.Return<boolean, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;

  const info = yield* fileSystem
    .stat(path)
    .pipe(Effect.catchIf(isNotFound, () => Effect.undefined));

  return info?.type === 'File';
});

// A JSON file is a record only beside the report of its name, which is a file named for a range, so
// an input file kept in the folder is not read. Only fyr writes a JSON file beside such a report, so
// one that is no record of its report stops the read.
export const readAllRecords = Effect.fn('readAllRecords')(function* (
  folder: string,
): Effect.fn.Return<
  readonly ReviewRecord[],
  ReviewFileError | PlatformError.PlatformError,
  FileSystem.FileSystem
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const names = new Set(yield* fileSystem.readDirectory(folder));

  const reports = [...names]
    .filter((name) => name.endsWith(recordExtension))
    .map((name) => `${name.slice(0, -recordExtension.length)}${reportExtension}`)
    .filter((report) => names.has(report) && readReportRange(report) !== undefined);

  const fileReports = yield* Effect.filter(reports, (report) => isFile(join(folder, report)));
  const records = yield* Effect.forEach(fileReports, (report) => readRecord(folder, report));

  return records.filter(Predicate.isNotUndefined);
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

// A schema problem quotes the input it rejects in JSON, which leaves some line breaks raw.
const describeInvalid = (kind: string, file: string, problem: string): ReviewFileError =>
  new ReviewFileError({
    message: `the ${kind} file ${file} is invalid: ${escapeRawLineBreaks(problem)}`,
  });

// Reads an input file as `decode` does, and fails on a key that one of its objects holds twice.
const readInputFile = Effect.fn('readInputFile')(function* <Value>(
  kind: string,
  file: string,
  decode: (text: string) => Effect.Effect<Value, Schema.SchemaError>,
): Effect.fn.Return<Value, ReviewFileError | PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem.readFileString(file);

  const value = yield* decode(text).pipe(
    Effect.mapError((error) => describeInvalid(kind, file, error.message)),
  );

  const repeatedKey = findRepeatedKey(text);

  if (repeatedKey !== undefined) {
    return yield* describeInvalid(kind, file, `it holds the key ${quote(repeatedKey)} twice`);
  }

  return value;
});

export const readFindingsFile = (file: string): InputRead<readonly Finding[]> =>
  readInputFile('findings', file, decodeFindings);

export const readVerdictsFile = (file: string): InputRead<RequestedVerdicts> =>
  readInputFile('verdicts', file, decodeVerdicts);
