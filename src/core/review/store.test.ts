import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem, Result } from 'effect';
import { describe, expect } from 'vitest';

import {
  commitAt,
  findReviewFolder,
  inReviewRepository,
  linearHistory,
  writeReport,
} from '../../../tests/reviewRepository.ts';
import type { CurrentRecord } from './record.ts';
import { readAllRecords, readRecord, ReviewFileError, walkChain } from './store.ts';

const reportName = `${commitAt(1)}..${commitAt(3)}.md`;

const recordName = `${commitAt(1)}..${commitAt(3)}.json`;

const nextReportName = `${commitAt(1)}..${commitAt(5)}.md`;

const nextRecordName = `${commitAt(1)}..${commitAt(5)}.json`;

const makeRecord = (fields: Partial<CurrentRecord> = {}): CurrentRecord => ({
  version: 2,
  report: reportName,
  base: commitAt(1),
  head: commitAt(3),
  from: commitAt(1),
  previous: null,
  status: 'complete',
  clean: true,
  independent: true,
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

  it.effect('reads a record of the first format, which holds only finding IDs', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const { version: _version, ...stored } = makeRecord();

        yield* writeRecordFile(commonFolder, recordName, { ...stored, findings: ['1'] });

        const record = yield* readRecord(findReviewFolder(commonFolder), reportName);

        expect(record).toEqual({ ...makeRecord(), version: 1, findings: ['1'] });
      }),
    ),
  );

  it.effect('reads a record without the independent key as not independent', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const { independent: _independent, ...stored } = makeRecord();

        yield* writeRecordFile(commonFolder, recordName, stored);

        const record = yield* readRecord(findReviewFolder(commonFolder), reportName);

        expect(record).toEqual(makeRecord({ independent: false }));
      }),
    ),
  );

  it.effect('fails when the record file holds the record of another report', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const file = yield* writeRecordFile(
          commonFolder,
          recordName,
          makeRecord({ report: 'other\nResult: recorded.md' }),
        );

        const reading = readRecord(findReviewFolder(commonFolder), reportName);

        expect(yield* Effect.result(reading)).toEqual(
          Result.fail(
            new ReviewFileError({
              message:
                `the review record ${file} is unreadable: it holds the record of ` +
                '"other\\nResult: recorded.md"',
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

describe('readRecord with a key twice', () => {
  it.effect('fails, since the last value would hide the first one', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = yield* writeRecordFile(commonFolder, recordName, makeRecord());
        const text = yield* fileSystem.readFileString(file);

        yield* fileSystem.writeFileString(file, text.replace(/^\{/u, '{"status":"incomplete",'));

        const reading = readRecord(findReviewFolder(commonFolder), reportName);
        const result = yield* Effect.result(reading);

        expect(Result.isFailure(result) && result.failure.message).toBe(
          `the review record ${file} is unreadable: it holds the key "status" twice`,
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
        const nextRecord = makeRecord({ report: nextReportName, head: commitAt(5) });

        yield* writeRecordFile(commonFolder, recordName, makeRecord());
        yield* writeReport(commonFolder, reportName);
        yield* writeRecordFile(commonFolder, nextRecordName, nextRecord);
        yield* writeReport(commonFolder, nextReportName);
        yield* fileSystem.writeFileString(join(findReviewFolder(commonFolder), 'notes.txt'), '{');

        const records = yield* readAllRecords(findReviewFolder(commonFolder));

        expect(
          records.toSorted((first, second) => first.report.localeCompare(second.report)),
        ).toEqual([makeRecord(), nextRecord]);
      }),
    ),
  );

  it.effect('skips a JSON file with no report beside it, such as a findings file', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, recordName, makeRecord());
        yield* writeReport(commonFolder, reportName);
        yield* writeRecordFile(commonFolder, 'findings.json', ['1', 'Unsure 1']);

        const records = yield* readAllRecords(findReviewFolder(commonFolder));

        expect(records).toEqual([makeRecord()]);
      }),
    ),
  );

  it.effect('skips a JSON file beside a report that names no range, such as findings files', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, recordName, makeRecord());
        yield* writeReport(commonFolder, reportName);
        yield* writeRecordFile(commonFolder, 'findings.json', ['1']);
        yield* writeReport(commonFolder, 'findings.md');

        const reading = readAllRecords(findReviewFolder(commonFolder));

        expect(yield* Effect.result(reading)).toEqual(Result.succeed([makeRecord()]));
      }),
    ),
  );

  it.effect('skips a JSON file beside a folder of the report name', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const folder = findReviewFolder(commonFolder);

        yield* writeRecordFile(commonFolder, recordName, makeRecord());
        yield* writeReport(commonFolder, reportName);
        yield* fileSystem.makeDirectory(join(folder, nextReportName));
        yield* fileSystem.writeFileString(join(folder, nextRecordName), '{');

        const reading = readAllRecords(findReviewFolder(commonFolder));

        expect(yield* Effect.result(reading)).toEqual(Result.succeed([makeRecord()]));
      }),
    ),
  );

  it.effect('fails and names a JSON file that does not decode', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, recordName, makeRecord());

        const file = yield* writeRecordFile(commonFolder, nextRecordName, {
          report: nextReportName,
        });

        yield* writeReport(commonFolder, nextReportName);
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

        const file = yield* writeRecordFile(commonFolder, nextRecordName, makeRecord());

        yield* writeReport(commonFolder, nextReportName);
        const reading = readAllRecords(findReviewFolder(commonFolder));

        expect(yield* Effect.result(reading)).toEqual(
          Result.fail(
            new ReviewFileError({
              message: `the review record ${file} is unreadable: it holds the record of "${reportName}"`,
            }),
          ),
        );
      }),
    ),
  );
});

describe('walkChain', () => {
  const first = makeRecord({ report: 'first.md' });

  const second = makeRecord({
    report: 'second.md',
    head: commitAt(4),
    from: commitAt(3),
    previous: 'first.md',
  });

  const third = makeRecord({
    report: 'third.md',
    head: commitAt(5),
    from: commitAt(4),
    previous: 'second.md',
  });

  it.effect('ends at a record with no previous record', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const chain = yield* walkChain(findReviewFolder(commonFolder), first);

        expect(chain).toEqual({ records: [first], end: 'root' });
      }),
    ),
  );

  it.effect('lists the records from the head back to the root', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, 'first.json', first);
        yield* writeRecordFile(commonFolder, 'second.json', second);

        const chain = yield* walkChain(findReviewFolder(commonFolder), third);

        expect(chain).toEqual({ records: [third, second, first], end: 'root' });
      }),
    ),
  );

  it.effect('ends with a gap at a previous record that does not exist', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, 'second.json', second);

        const chain = yield* walkChain(findReviewFolder(commonFolder), third);

        expect(chain).toEqual({ records: [third, second], end: 'gap', previous: 'first.md' });
      }),
    ),
  );

  it.effect('ends with a gap at a previous record whose head is not the from of the next', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeRecordFile(commonFolder, 'first.json', { ...first, head: commitAt(2) });
        yield* writeRecordFile(commonFolder, 'second.json', second);

        const chain = yield* walkChain(findReviewFolder(commonFolder), third);

        expect(chain).toEqual({ records: [third, second], end: 'gap', previous: 'first.md' });
      }),
    ),
  );

  it.effect('ends with a loop at a previous record that the walk saw before', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const looped = { ...first, previous: 'third.md' };

        yield* writeRecordFile(commonFolder, 'first.json', looped);
        yield* writeRecordFile(commonFolder, 'second.json', second);

        const chain = yield* walkChain(findReviewFolder(commonFolder), third);

        expect(chain).toEqual({
          records: [third, second, looped],
          end: 'loop',
          previous: 'third.md',
        });
      }),
    ),
  );
});
