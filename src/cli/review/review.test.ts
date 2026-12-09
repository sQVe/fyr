import { join } from 'node:path';
import { pid } from 'node:process';

import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { TestConsole } from 'effect/testing';
import { describe, expect } from 'vitest';

import { usage } from '../../../tests/cliHarness.ts';
import { takeLock } from '../../../tests/lockFiles.ts';
import {
  commitAt,
  inReviewRepository,
  linearHistory,
  findReviewFolder,
  listReviewFiles,
  outsideCommit,
  readRecordFile,
  writeReport,
} from '../../../tests/reviewRepository.ts';
import type { FakeHistory, ReviewServices } from '../../../tests/reviewRepository.ts';
import { runReviewCommand } from './review.ts';

const firstName = `${commitAt(1)}..${commitAt(3)}.md`;
const firstRecordName = `${commitAt(1)}..${commitAt(3)}.json`;
const nextName = `${commitAt(1)}..${commitAt(5)}.md`;
const nextRecordName = `${commitAt(1)}..${commitAt(5)}.json`;

const joinLines = (lines: readonly unknown[]): string =>
  lines.map((line) => `${String(line)}\n`).join('');

// Runs one `fyr review` command and returns what it printed. Earlier commands of the same test
// printed to the same console, so only the lines of this one count.
const runReview = (reviewArguments: string[]) =>
  Effect.gen(function* () {
    const logsBefore = (yield* TestConsole.logLines).length;
    const errorsBefore = (yield* TestConsole.errorLines).length;
    const exitCode = yield* runReviewCommand(reviewArguments, usage);
    const logLines = yield* TestConsole.logLines;
    const errorLines = yield* TestConsole.errorLines;

    return {
      exitCode,
      stdout: joinLines(logLines.slice(logsBefore)),
      stderr: joinLines(errorLines.slice(errorsBefore)),
    };
  });

const inRepository = <Value, Failure>(
  history: FakeHistory,
  effect: (commonFolder: string) => Effect.Effect<Value, Failure, ReviewServices>,
) => inReviewRepository(history, effect).pipe(Effect.provide(TestConsole.layer));

// Writes `value` as JSON to a file outside the review folder, as a skill would.
const writeJson = (commonFolder: string, name: string, value: unknown) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const file = join(commonFolder, name);

    yield* fileSystem.writeFileString(file, JSON.stringify(value));

    return file;
  });

const recordArguments = (
  report: string,
  findings: string,
  commits: { base: string; head: string; from: string },
) => [
  'record',
  '--report',
  report,
  '--base',
  commits.base,
  '--head',
  commits.head,
  '--from',
  commits.from,
  '--status',
  'complete',
  '--findings',
  findings,
];

const firstRound = { base: commitAt(1), head: commitAt(3), from: commitAt(1) };
const nextRound = { base: commitAt(1), head: commitAt(5), from: commitAt(3) };

// Records the whole-range round of commits 1 to 3 with findings 1 and 2, and returns its report.
const recordFirstRound = (commonFolder: string) =>
  Effect.gen(function* () {
    const report = yield* writeReport(commonFolder, firstName);
    const findings = yield* writeJson(commonFolder, 'first.json', ['1', '2']);
    const result = yield* runReview(recordArguments(report, findings, firstRound));

    expect(result.exitCode).toBe(0);

    return report;
  });

// Records the first round, then an incremental round to commit 5 with finding 3, and returns the
// report of the second.
const recordTwoRounds = (commonFolder: string) =>
  Effect.gen(function* () {
    yield* recordFirstRound(commonFolder);

    const report = yield* writeReport(commonFolder, nextName);
    const findings = yield* writeJson(commonFolder, 'next.json', ['3']);
    const result = yield* runReview(recordArguments(report, findings, nextRound));

    expect(result.exitCode).toBe(0);

    return report;
  });

describe('fyr review record', () => {
  it.effect('records the round beside its report', () =>
    inRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const findings = yield* writeJson(commonFolder, 'findings.json', ['24', 'Unsure 1']);
        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({ exitCode: 0, stdout: 'Result: recorded\n', stderr: '' });
        expect(yield* listReviewFiles(commonFolder)).toEqual([firstRecordName, firstName]);

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toEqual({
          report: firstName,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          previous: null,
          status: 'complete',
          clean: true,
          findings: ['24', 'Unsure 1'],
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('refuses a report outside the review folder and writes nothing', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const outsideReport = join(commonFolder, firstName);
        const fileSystem = yield* FileSystem.FileSystem;

        yield* writeReport(commonFolder, nextName);
        yield* fileSystem.writeFileString(outsideReport, '# Review\n');

        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const result = yield* runReview(recordArguments(outsideReport, findings, firstRound));

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: the report ${outsideReport} is not in ${findReviewFolder(commonFolder)}\n` +
            'Result: report-outside-reviews\n',
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([nextName]);
      }),
    ),
  );

  it.effect('refuses a report that does not exist', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* writeReport(commonFolder, nextName);

        const report = join(findReviewFolder(commonFolder), firstName);
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({
          exitCode: 2,
          stdout: `Refused: the report ${report} does not exist\nResult: missing-report\n`,
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([nextName]);
      }),
    ),
  );

  it.effect('refuses a report that is not a Markdown file', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, 'notes.txt');
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: the report ${report} is not a Markdown file; its name must end in .md\n` +
            'Result: report-not-markdown\n',
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual(['notes.txt']);
      }),
    ),
  );

  it.effect.each([
    {
      option: '--base',
      commits: { base: 'main~9', head: commitAt(3), from: '^1111111' },
      name: 'main~9',
    },
    {
      option: '--head',
      commits: { base: commitAt(1), head: 'topic', from: commitAt(1) },
      name: 'topic',
    },
    {
      option: '--from',
      commits: { base: commitAt(1), head: commitAt(3), from: '^1111111' },
      name: '^1111111',
    },
  ])(
    'refuses the first commit name that names no commit, in $option',
    ({ option, commits, name }) =>
      inRepository(linearHistory, (commonFolder) =>
        Effect.gen(function* () {
          const report = yield* writeReport(commonFolder, firstName);
          const findings = yield* writeJson(commonFolder, 'findings.json', []);
          const result = yield* runReview(recordArguments(report, findings, commits));

          expect(result).toEqual({
            exitCode: 2,
            stdout: `Refused: ${option} '${name}' names no commit\nResult: unknown-commit\n`,
            stderr: '',
          });

          expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
        }),
      ),
  );

  it.effect('refuses a base and a from that are no ancestors of the head', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const commits = { base: commitAt(4), head: commitAt(3), from: outsideCommit };
        const result = yield* runReview(recordArguments(report, findings, commits));

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: --base ${commitAt(4)} is not an ancestor of --head ${commitAt(3)}\n` +
            `Refused: --from ${outsideCommit} is not an ancestor of --head ${commitAt(3)}\n` +
            'Result: base-not-ancestor\n',
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('refuses a round whose report already has a record, and keeps that record', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const recordBefore = yield* readRecordFile(commonFolder, firstRecordName);
        const findings = yield* writeJson(commonFolder, 'again.json', ['9']);
        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({
          exitCode: 2,
          stdout: `Refused: the report ${firstName} already has a record\nResult: record-exists\n`,
          stderr: '',
        });

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toEqual(recordBefore);
      }),
    ),
  );

  it.effect('refuses an incremental round whose from is the head of no record', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* recordFirstRound(commonFolder);

        const report = yield* writeReport(commonFolder, nextName);
        const findings = yield* writeJson(commonFolder, 'next.json', ['3']);
        const commits = { base: commitAt(1), head: commitAt(5), from: commitAt(2) };
        const result = yield* runReview(recordArguments(report, findings, commits));

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: --from ${commitAt(2)} is not --base, and no review record has it as ` +
            'its head\nResult: unknown-from\n',
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([
          firstRecordName,
          firstName,
          nextName,
        ]);
      }),
    ),
  );
});

describe('fyr review verdicts', () => {
  it.effect('adds the verdicts to the record of the report', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1': { verdict: 'fixed', commit: commitAt(4) },
          '3': { verdict: 'not-worth-changing' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result).toEqual({ exitCode: 0, stdout: 'Result: recorded\n', stderr: '' });

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {
            '1': { verdict: 'fixed', commit: commitAt(4) },
            '3': { verdict: 'not-worth-changing' },
          },
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([
          firstRecordName,
          firstName,
          nextRecordName,
          nextName,
        ]);
      }),
    ),
  );

  it.effect('refuses a report outside the review folder', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        yield* recordFirstRound(commonFolder);

        const outsideReport = join(commonFolder, firstName);
        const fileSystem = yield* FileSystem.FileSystem;

        yield* fileSystem.writeFileString(outsideReport, '# Review\n');

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1': { verdict: 'incorrect' },
        });

        const result = yield* runReview([
          'verdicts',
          '--report',
          outsideReport,
          '--verdicts',
          verdicts,
        ]);

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: the report ${outsideReport} is not in ${findReviewFolder(commonFolder)}\n` +
            'Result: report-outside-reviews\n',
          stderr: '',
        });

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('refuses a report that has no record', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1': { verdict: 'incorrect' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: the report ${firstName} has no review record; run fyr review record ` +
            'first\nResult: no-record\n',
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('refuses a finding that no record of the chain lists, and records no verdict', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '2': { verdict: 'incorrect' },
          '9': { verdict: 'blocked' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: finding '9' is in no record of the chain of ${nextName}\n` +
            'Result: unknown-finding\n',
          stderr: '',
        });

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('refuses a fixed commit outside the range from the base to the checkout', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1': { verdict: 'fixed', commit: commitAt(1) },
          '2': { verdict: 'fixed', commit: outsideCommit },
          '3': { verdict: 'fixed', commit: commitAt(5) },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);
        const range = `${commitAt(1)}..HEAD`;

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: the fixed commit ${commitAt(1)} of finding '1' is not in ${range}\n` +
            `Refused: the fixed commit ${outsideCommit} of finding '2' is not in ${range}\n` +
            'Result: fixed-outside-range\n',
          stderr: '',
        });

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('refuses a fixed commit that names no commit', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '3': { verdict: 'fixed', commit: 'no-such-commit' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            "Refused: the fixed commit 'no-such-commit' of finding '3' names no commit\n" +
            'Result: unknown-commit\n',
          stderr: '',
        });

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );
});

describe('fyr review, on a bad call', () => {
  it.effect.each([
    {
      case: 'no command',
      reviewArguments: [],
      problem: 'review needs a command: record or verdicts',
    },
    {
      case: 'an unknown command',
      reviewArguments: ['show'],
      problem: "unknown review command 'show'",
    },
    {
      case: 'a missing option',
      reviewArguments: ['verdicts', '--report', 'a.md'],
      problem: 'review verdicts needs --verdicts <json-file>',
    },
    {
      case: 'an unknown option',
      reviewArguments: ['record', '--json'],
      problem: "unknown option '--json' for review record",
    },
    {
      case: 'an extra argument',
      reviewArguments: ['verdicts', 'a.md'],
      problem: "unexpected argument 'a.md' for review verdicts",
    },
    {
      case: 'a status that is not one',
      reviewArguments: [
        'record',
        '--report',
        'a.md',
        '--base',
        'main',
        '--head',
        'HEAD',
        '--from',
        'main',
        '--status',
        'done',
        '--findings',
        'f.json',
      ],
      problem: "'done' is not a review status; use complete or incomplete",
    },
  ])('prints the problem and the usage for $case', ({ reviewArguments, problem }) =>
    inRepository(linearHistory, () =>
      Effect.gen(function* () {
        const result = yield* runReview(reviewArguments);

        expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
      }),
    ),
  );

  it.effect.each([
    { case: 'is not JSON', findings: '[1, ' },
    { case: 'repeats a finding', findings: '["1", "1"]' },
    { case: 'holds an empty finding', findings: '[""]' },
  ])('stops when the findings file $case, and writes nothing', ({ findings }) =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const fileSystem = yield* FileSystem.FileSystem;
        const findingsFile = join(commonFolder, 'findings.json');

        yield* fileSystem.writeFileString(findingsFile, findings);

        const result = yield* runReview(recordArguments(report, findingsFile, firstRound));

        const stopLine = `fyr: review record stopped: the findings file ${findingsFile} is invalid: `;

        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr.startsWith(stopLine)).toBe(true);

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect.each([
    { case: 'names a verdict that does not exist', verdict: { verdict: 'wontfix' } },
    { case: 'gives a fixed verdict no commit', verdict: { verdict: 'fixed' } },
    {
      case: 'gives another verdict a commit',
      verdict: { verdict: 'incorrect', commit: commitAt(4) },
    },
  ])('stops when the verdicts file $case, and records nothing', ({ verdict }) =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', { '1': verdict });
        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        const stopLine = `fyr: review verdicts stopped: the verdicts file ${verdicts} is invalid: `;

        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr.startsWith(stopLine)).toBe(true);

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('stops while another process holds the lock of the record', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const otherProcess = yield* takeLock(findReviewFolder(commonFolder), firstName);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1': { verdict: 'incorrect' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(otherProcess.outcome).toBe('taken');

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr:
            `fyr: review verdicts stopped: process ${String(pid)} holds the lock of the review ` +
            `record of ${firstName}\n`,
        });

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('stops when the findings file is missing', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const findingsFile = join(commonFolder, 'findings.json');
        const result = yield* runReview(recordArguments(report, findingsFile, firstRound));
        const stopLine = `fyr: review record stopped: the findings file ${findingsFile} is unreadable: ENOENT`;

        expect(result.exitCode).toBe(2);
        expect(result.stderr.startsWith(stopLine)).toBe(true);
        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('stops when the verdicts file is missing', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const verdicts = join(commonFolder, 'verdicts.json');
        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);
        const stopLine = `fyr: review verdicts stopped: the verdicts file ${verdicts} is unreadable: ENOENT`;

        expect(result.exitCode).toBe(2);
        expect(result.stderr.startsWith(stopLine)).toBe(true);
      }),
    ),
  );

  it.effect.each([
    { case: 'is not a record', content: '{"report": "a.md"}' },
    { case: 'is not JSON', content: '{' },
  ])('stops when the record of the report $case, and keeps it', ({ content }) =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const fileSystem = yield* FileSystem.FileSystem;
        const recordFile = join(findReviewFolder(commonFolder), firstRecordName);

        yield* fileSystem.writeFileString(recordFile, content);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {});
        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);
        const stopLine = `fyr: review verdicts stopped: the review record ${recordFile} is unreadable: `;

        expect(result.exitCode).toBe(2);
        expect(result.stderr.startsWith(stopLine)).toBe(true);
        expect(yield* fileSystem.readFileString(recordFile)).toBe(content);
      }),
    ),
  );

  it.effect('stops when the record of the report is a folder', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const fileSystem = yield* FileSystem.FileSystem;
        const recordFile = join(findReviewFolder(commonFolder), firstRecordName);

        yield* fileSystem.makeDirectory(recordFile);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {});
        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr:
            `fyr: review verdicts stopped: the review record ${recordFile} is unreadable: ` +
            `EISDIR: illegal operation on a directory, read\n`,
        });
      }),
    ),
  );

  it.effect('stops an incremental round when another record cannot be read', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const otherRecord = join(findReviewFolder(commonFolder), 'other.json');
        const report = yield* writeReport(commonFolder, nextName);

        yield* fileSystem.writeFileString(otherRecord, '{');

        const findings = yield* writeJson(commonFolder, 'next.json', []);
        const result = yield* runReview(recordArguments(report, findings, nextRound));
        const stopLine = `fyr: review record stopped: the review record ${otherRecord} is unreadable: `;

        expect(result.exitCode).toBe(2);
        expect(result.stderr.startsWith(stopLine)).toBe(true);
        expect(yield* listReviewFiles(commonFolder)).toEqual([nextName, 'other.json']);
      }),
    ),
  );
});
