import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem, Result } from 'effect';
import { describe, expect } from 'vitest';

import {
  commitAt,
  findReviewFolder,
  inReviewRepository,
  linearHistory,
} from '../../../tests/reviewRepository.ts';
import type { ReviewRecord } from './record.ts';
import { readAllRecords, readRecord, ReviewFileError } from './store.ts';

const reportName = `${commitAt(1)}..${commitAt(3)}.md`;

const recordName = `${commitAt(1)}..${commitAt(3)}.json`;

const makeRecord = (fields: Partial<ReviewRecord> = {}) => ({
  report: reportName,
  base: commitAt(1),
  head: commitAt(3),
  from: commitAt(1),
  previous: null,
  status: 'complete',
  clean: true,
  findings: [],
  verdicts: {},
  ...fields,
});

// Writes `record` as the file `name` in the review folder, and returns the file.
const writeRecordFile = (commonFolder: string, name: string, record: unknown) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = findReviewFolder(commonFolder);
    const file = join(folder, name);

    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* fileSystem.writeFileString(file, JSON.stringify(record));

    return file;
  });

describe('readRecord', () => {
  it.effect('reads the record of the report', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, recordName, makeRecord());

        const record = yield* readRecord(findReviewFolder(commonFolder), reportName);

        expect(record).toEqual(makeRecord());
      }),
    ),
  );

  it.effect('fails when the record file holds the record of another report', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const file = yield* writeRecordFile(
          commonFolder,
          recordName,
          makeRecord({ report: 'other.md' }),
        );

        const reading = readRecord(findReviewFolder(commonFolder), reportName);

        expect(yield* Effect.result(reading)).toEqual(
          Result.fail(
            new ReviewFileError({
              message: `the review record ${file} is unreadable: it holds the record of other.md`,
            }),
          ),
        );
      }),
    ),
  );

  it.effect.each([
    { case: 'holds a slash', previous: '../other.md' },
    { case: 'is not a Markdown file', previous: 'other.txt' },
  ])('fails when the name of the previous report $case', ({ previous }) =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const file = yield* writeRecordFile(commonFolder, recordName, makeRecord({ previous }));
        const reading = readRecord(findReviewFolder(commonFolder), reportName);
        const result = yield* Effect.result(reading);

        expect(Result.isFailure(result) && result.failure.message).toMatch(
          `the review record ${file} is unreadable: `,
        );
      }),
    ),
  );
});

describe('readAllRecords', () => {
  it.effect('reads every record of the folder and skips other files', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const nextRecord = makeRecord({ report: 'next.md', head: commitAt(5) });

        yield* writeRecordFile(commonFolder, recordName, makeRecord());
        yield* writeRecordFile(commonFolder, 'next.json', nextRecord);
        yield* fileSystem.writeFileString(join(findReviewFolder(commonFolder), 'notes.txt'), '{');

        const records = yield* readAllRecords(findReviewFolder(commonFolder));

        expect(
          records.toSorted((first, second) => first.report.localeCompare(second.report)),
        ).toEqual([makeRecord(), nextRecord]);
      }),
    ),
  );

  it.effect('fails and names a JSON file that does not decode', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, recordName, makeRecord());

        const file = yield* writeRecordFile(commonFolder, 'other.json', { report: 'other.md' });
        const result = yield* Effect.result(readAllRecords(findReviewFolder(commonFolder)));

        expect(Result.isFailure(result) && result.failure.message).toMatch(
          `the review record ${file} is unreadable: `,
        );
      }),
    ),
  );

  it.effect('fails and names a JSON file that holds the record of another report', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, recordName, makeRecord());

        const file = yield* writeRecordFile(commonFolder, 'copy.json', makeRecord());
        const reading = readAllRecords(findReviewFolder(commonFolder));

        expect(yield* Effect.result(reading)).toEqual(
          Result.fail(
            new ReviewFileError({
              message: `the review record ${file} is unreadable: it holds the record of ${reportName}`,
            }),
          ),
        );
      }),
    ),
  );
});
