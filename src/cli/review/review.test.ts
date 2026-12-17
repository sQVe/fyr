import { join } from 'node:path';
import { pid } from 'node:process';

import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestConsole } from 'effect/testing';
import { describe, expect } from 'vitest';

import { refuseGh, refusingEffects, unusedPaths, usage } from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import { failLockRemoval, takeLock, withLockFiles } from '../../../tests/lockFiles.ts';
import {
  atCheckout,
  commitAt,
  inReviewRepository,
  linearHistory,
  findReviewFolder,
  listReviewFiles,
  makeFinding,
  outsideCommit,
  readRecordFile,
  shortCommitAt,
  writeReport,
} from '../../../tests/reviewRepository.ts';
import type { FakeHistory, ReviewServices } from '../../../tests/reviewRepository.ts';
import { nameRecordLock } from '../../core/review/store.ts';
import { runCli } from '../cli.ts';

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

    const exitCode = yield* runCli(
      ['review', ...reviewArguments],
      unusedPaths,
      refusingEffects,
    ).pipe(withGh(refuseGh), Effect.provide(SecureRandom.layerWebCrypto));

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
  independence = 'kept',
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
  '--independence',
  independence,
  '--findings',
  findings,
];

const firstRound = { base: commitAt(1), head: commitAt(3), from: commitAt(1) };
const nextRound = { base: commitAt(1), head: commitAt(5), from: commitAt(3) };

// Records the whole-range round of commits 1 to 3 with findings 1 and 2, and returns its report.
const recordFirstRound = (commonFolder: string) =>
  Effect.gen(function* () {
    const report = yield* writeReport(commonFolder, firstName);

    const findings = yield* writeJson(commonFolder, 'first.json', [
      makeFinding('1'),
      makeFinding('2'),
    ]);

    const result = yield* atCheckout(
      commonFolder,
      firstRound.head,
      runReview(recordArguments(report, findings, firstRound)),
    );

    expect(result.exitCode).toBe(0);

    return report;
  });

// Records the first round, then an incremental round to commit 5 with finding 3, and returns the
// report of the second.
const recordTwoRounds = (commonFolder: string) =>
  Effect.gen(function* () {
    yield* recordFirstRound(commonFolder);

    const report = yield* writeReport(commonFolder, nextName);
    const findings = yield* writeJson(commonFolder, 'next.json', [makeFinding('3')]);

    const result = yield* atCheckout(
      commonFolder,
      nextRound.head,
      runReview(recordArguments(report, findings, nextRound)),
    );

    expect(result.exitCode).toBe(0);

    return report;
  });

describe('fyr review record', () => {
  it.effect('records the round beside its report', () =>
    inRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);

        const findings = yield* writeJson(commonFolder, 'findings.json', [
          makeFinding('24', { rating: 'high', writeSafety: true, origin: 'existing' }),
          { id: '25', place: 'src/other.ts', status: 'unsure' },
        ]);

        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({ exitCode: 0, stdout: 'Result: recorded\n', stderr: '' });
        expect(yield* listReviewFiles(commonFolder)).toEqual([firstRecordName, firstName]);

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toEqual({
          version: 2,
          report: firstName,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          previous: null,
          status: 'complete',
          clean: true,
          independent: true,
          findings: [
            {
              id: '24',
              place: 'src/owner.ts:1',
              status: 'confirmed',
              rating: 'high',
              writeSafety: true,
              origin: 'existing',
            },
            { id: '25', place: 'src/other.ts', status: 'unsure' },
          ],
          verdicts: {},
        });
      }),
    ),
  );

  it.effect.each([
    { independence: 'kept', independent: true },
    { independence: 'lost', independent: false },
  ])(
    'stores the independence $independence as independent: $independent',
    ({ independence, independent }) =>
      inRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
        Effect.gen(function* () {
          const report = yield* writeReport(commonFolder, firstName);
          const findings = yield* writeJson(commonFolder, 'findings.json', []);
          const recordCall = recordArguments(report, findings, firstRound, independence);
          const result = yield* runReview(recordCall);

          expect(result).toEqual({ exitCode: 0, stdout: 'Result: recorded\n', stderr: '' });

          expect(yield* readRecordFile(commonFolder, firstRecordName)).toMatchObject({
            independent,
          });
        }),
      ),
  );

  it.effect('refuses a call without --independence and writes nothing', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const recordCall = recordArguments(report, findings, firstRound);

        recordCall.splice(recordCall.indexOf('--independence'), 2);

        const result = yield* runReview(recordCall);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: `fyr: review record needs --independence <kept|lost>\n${usage}`,
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('refuses a value that is no independence and writes nothing', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const recordCall = recordArguments(report, findings, firstRound, 'x\nResult: recorded');
        const result = yield* runReview(recordCall);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: 'fyr: "x\\nResult: recorded" is not an independence; use kept or lost\n' + usage,
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('refuses a base and a from that are no ancestors of the head', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const reportName = `${commitAt(4)}..${commitAt(3)}.md`;
        const report = yield* writeReport(commonFolder, reportName);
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

        expect(yield* listReviewFiles(commonFolder)).toEqual([reportName]);
      }),
    ),
  );

  it.effect('refuses a round while the checkout is past its head, and writes no record', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({
          exitCode: 2,
          stdout:
            `Refused: the checkout is not --head ${commitAt(3)} with no change; check out --head ` +
            'with no change, untracked file or file git assumes unchanged or skips, and record the ' +
            'round before any fix or edit\n' +
            'Result: checkout-not-at-head\n',
          stderr: '',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('quotes a commit name and a report path with a line feed in its refusals', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, firstName);
        const missingReport = join(findReviewFolder(commonFolder), 'gone\nResult: recorded.md');
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const commits = { ...firstRound, base: 'main\nResult: recorded' };
        const badCommit = yield* runReview(recordArguments(report, findings, commits));
        const badReport = yield* runReview(recordArguments(missingReport, findings, firstRound));

        expect(badCommit.stdout).toBe(
          'Refused: --base "main\\nResult: recorded" names no commit\nResult: unknown-commit\n',
        );

        expect(badReport.stdout).toBe(
          `Refused: the report ${JSON.stringify(missingReport)} does not exist\n` +
            'Result: missing-report\n',
        );
      }),
    ),
  );
});

describe('fyr review record, on a report path with a line break that JSON leaves raw', () => {
  it.effect.each([
    { character: '\u2028', escaped: '\\u2028' },
    { character: '\u2029', escaped: '\\u2029' },
    { character: '\u0085', escaped: '\\u0085' },
  ])('escapes $escaped in the refusal', ({ character, escaped }) =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const folder = findReviewFolder(commonFolder);
        const missingReport = join(folder, `gone${character}Result: recorded.md`);
        const findings = yield* writeJson(commonFolder, 'findings.json', []);
        const result = yield* runReview(recordArguments(missingReport, findings, firstRound));

        expect(result.stdout).toBe(
          `Refused: the report "${folder}/gone${escaped}Result: recorded.md" does not exist\n` +
            'Result: missing-report\n',
        );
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
            `Refused: the fixed commit ${commitAt(1)} of finding "1" is not in ${range}\n` +
            `Refused: the fixed commit ${outsideCommit} of finding "2" is not in ${range}\n` +
            'Result: fixed-outside-range\n',
          stderr: '',
        });

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );
});

describe('fyr review status', () => {
  const statusArguments = ['status', '--base', shortCommitAt(1), '--head', shortCommitAt(3)];

  it.effect('reports a head that no round covers', () =>
    inRepository(linearHistory, () =>
      Effect.gen(function* () {
        expect(yield* runReview(statusArguments)).toEqual({
          exitCode: 1,
          stdout:
            'Refused: no clean, complete, independent review record covers ' +
            `${commitAt(1)}..${commitAt(3)}\nResult: unreviewed-head\n`,
          stderr: '',
        });
      }),
    ),
  );

  it.effect('reports an open finding, then a settled head, and writes nothing itself', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const open = yield* runReview(statusArguments);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1': { verdict: 'follow-up', ticket: 'ME-1' },
          '2': { verdict: 'not-worth-changing' },
        });

        yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        const before = yield* readRecordFile(commonFolder, firstRecordName);
        const settled = yield* runReview(statusArguments);

        expect(open.exitCode).toBe(1);
        expect(open.stdout).toContain('Result: untriaged-finding\n');
        expect(settled).toEqual({ exitCode: 0, stdout: 'Result: settled\n', stderr: '' });
        expect(yield* readRecordFile(commonFolder, firstRecordName)).toEqual(before);
        expect(yield* listReviewFiles(commonFolder)).toEqual([firstRecordName, firstName]);
      }),
    ),
  );

  it.effect('refuses a name that names no commit', () =>
    inRepository(linearHistory, () =>
      Effect.gen(function* () {
        const result = yield* runReview(['status', '--base', 'main', '--head', commitAt(3)]);

        expect(result).toEqual({
          exitCode: 2,
          stdout: 'Refused: --base "main" names no commit\nResult: unknown-commit\n',
          stderr: '',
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
      problem: 'review needs a command: record, verdicts or status',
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
        'done\nResult: recorded',
        '--independence',
        'kept',
        '--findings',
        'f.json',
      ],
      problem: '"done\\nResult: recorded" is not a review status; use complete or incomplete',
    },
  ])('prints the problem and the usage for $case', ({ reviewArguments, problem }) =>
    inRepository(linearHistory, () =>
      Effect.gen(function* () {
        const result = yield* runReview(reviewArguments);

        expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
      }),
    ),
  );

  it.effect.each(['--base', '--head', '--from'])(
    'prints the problem and the usage for a NUL in %s, and writes nothing',
    (option) =>
      inRepository(linearHistory, (commonFolder) =>
        Effect.gen(function* () {
          const report = yield* writeReport(commonFolder, firstName);
          const findings = yield* writeJson(commonFolder, 'findings.json', []);
          const recordCall = recordArguments(report, findings, firstRound);
          const optionIndex = recordCall.indexOf(option);

          recordCall[optionIndex + 1] = `${commitAt(1)}\u0000`;

          const result = yield* runReview(recordCall);

          expect(result).toEqual({
            exitCode: 2,
            stdout: '',
            stderr: `fyr: ${option} holds a NUL character, which no commit name holds\n${usage}`,
          });

          expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
        }),
      ),
  );

  it.effect.each([
    { case: 'is not JSON', findings: '[1, ' },
    { case: 'holds only finding IDs', findings: '["1"]' },
    { case: 'repeats a finding', findings: JSON.stringify([makeFinding('1'), makeFinding('1')]) },
    { case: 'holds an empty ID', findings: JSON.stringify([makeFinding('')]) },
    {
      case: 'holds an ID with a line feed',
      findings: JSON.stringify([makeFinding('1\nResult: recorded')]),
    },
    {
      case: 'holds a place with a line feed',
      findings: JSON.stringify([makeFinding('1', { place: 'a.ts\nResult: recorded' })]),
    },
    {
      case: 'holds a confirmed finding without a rating',
      findings: JSON.stringify([{ ...makeFinding('1'), rating: undefined }]),
    },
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
    { case: 'gives a follow-up no ticket', verdict: { verdict: 'follow-up' } },
    {
      case: 'gives another verdict a commit',
      verdict: { verdict: 'incorrect', commit: commitAt(4) },
    },
    {
      case: 'gives a fixed commit with a NUL',
      verdict: { verdict: 'fixed', commit: `${shortCommitAt(2)}\u0000` },
    },
    {
      case: 'gives a fixed commit with a line feed',
      verdict: { verdict: 'fixed', commit: `${shortCommitAt(2)}\nResult: recorded` },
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

  it.effect('stops when the verdicts file holds a finding ID with a line feed', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1\nResult: recorded': { verdict: 'incorrect' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);
        const stopLine = `fyr: review verdicts stopped: the verdicts file ${verdicts} is invalid: `;

        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr.startsWith(stopLine)).toBe(true);
      }),
    ),
  );

  it.effect.each([
    {
      case: 'gives one finding ID twice',
      text: '{"1": {"verdict": "blocked"}, "\\u0031": {"verdict": "incorrect"}}',
      key: '1',
    },
    {
      case: 'gives one verdict twice',
      text: '{"1": {"verdict": "blocked", "verdict": "incorrect"}}',
      key: 'verdict',
    },
  ])('stops when the verdicts file $case, and records nothing', ({ text, key }) =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const fileSystem = yield* FileSystem.FileSystem;
        const verdicts = join(commonFolder, 'verdicts.json');

        yield* fileSystem.writeFileString(verdicts, text);

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr:
            `fyr: review verdicts stopped: the verdicts file ${verdicts} is invalid: ` +
            `it holds the key "${key}" twice\n`,
        });

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('records the round that --previous names for a whole-range round', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const previous = yield* recordTwoRounds(commonFolder);
        const report = yield* writeReport(commonFolder, `${commitAt(1)}..${commitAt(5)}-2.md`);
        const findings = yield* writeJson(commonFolder, 'whole.json', []);
        const wholeRound = { base: commitAt(1), head: commitAt(5), from: commitAt(1) };

        const result = yield* atCheckout(
          commonFolder,
          wholeRound.head,
          runReview([...recordArguments(report, findings, wholeRound), '--previous', previous]),
        );

        const recordName = `${commitAt(1)}..${commitAt(5)}-2.json`;

        expect(result).toEqual({ exitCode: 0, stdout: 'Result: recorded\n', stderr: '' });

        expect(yield* readRecordFile(commonFolder, recordName)).toMatchObject({
          previous: nextName,
        });
      }),
    ),
  );

  it.effect('stops when a finding holds one key twice, and records nothing', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const report = yield* writeReport(commonFolder, firstName);
        const findings = join(commonFolder, 'findings.json');
        const text = JSON.stringify([makeFinding('1')]);

        yield* fileSystem.writeFileString(findings, text.replace(/^\[\{/u, '[{"rating":"high",'));

        const result = yield* runReview(recordArguments(report, findings, firstRound));

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr:
            `fyr: review record stopped: the findings file ${findings} is invalid: ` +
            'it holds the key "rating" twice\n',
        });

        expect(yield* listReviewFiles(commonFolder)).toEqual([firstName]);
      }),
    ),
  );

  it.effect('escapes a line break of the verdicts file in its stop line', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);

        const verdicts = yield* writeJson(commonFolder, 'verdicts.json', {
          '1\u2028Result: recorded': { verdict: 'unknown' },
        });

        const result = yield* runReview(['verdicts', '--report', report, '--verdicts', verdicts]);

        expect(result.exitCode).toBe(2);
        expect(result.stderr).toContain('1\\u2028Result: recorded');
        expect(result.stderr).not.toContain('\u2028');
      }),
    ),
  );

  it.effect('stops while another process holds the lock of the record', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);

        const otherProcess = yield* takeLock(
          findReviewFolder(commonFolder),
          nameRecordLock(firstName),
        );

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
            `record of "${firstName}"\n`,
        });

        expect(yield* readRecordFile(commonFolder, firstRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('quotes a report name with a line feed while another process holds its lock', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const name = 'gone\nResult: recorded.md';
        const report = yield* writeReport(commonFolder, name);
        const otherProcess = yield* takeLock(findReviewFolder(commonFolder), nameRecordLock(name));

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
            'record of "gone\\nResult: recorded.md"\n',
        });
      }),
    ),
  );

  it.effect('names the refusal when the lock of the record cannot be removed after it', () =>
    inRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordFirstRound(commonFolder);
        const findings = yield* writeJson(commonFolder, 'again.json', [makeFinding('9')]);

        const result = yield* runReview(recordArguments(report, findings, firstRound)).pipe(
          withLockFiles(failLockRemoval('disk gone')),
        );

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: `fyr: review record stopped: the report "${firstName}" already has a record\n`,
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
        const stopLine = `fyr: review record stopped: ENOENT: no such file or directory, open '${findingsFile}'\n`;

        expect(result.exitCode).toBe(2);
        expect(result.stderr).toBe(stopLine);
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
        const stopLine = `fyr: review verdicts stopped: ENOENT: no such file or directory, open '${verdicts}'\n`;

        expect(result.exitCode).toBe(2);
        expect(result.stderr).toBe(stopLine);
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
          stderr: 'fyr: review verdicts stopped: EISDIR: illegal operation on a directory, read\n',
        });
      }),
    ),
  );
});
