import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem, Result, Schema } from 'effect';
import { describe, expect } from 'vitest';

import { failFileCall } from '../../../tests/lockFiles.ts';
import {
  commitAt,
  findReviewFolder,
  inReviewRepository,
  linearHistory,
  listReviewFiles,
  nextName,
  nextRecordName,
  readRecordFile,
  recordTwoRounds,
  shortCommitAt,
  wholeRangeName,
  wholeRecordName,
  writeReport,
} from '../../../tests/reviewRepository.ts';
import { Git, GitCommandError } from '../git.ts';
import { verdictsFile } from './record.ts';
import { recordReview, recordVerdicts, ReviewRefusedError } from './review.ts';

const unchangedBlob = 'a'.repeat(40);

const changedFile = `1 .M N... 100644 100644 100644 ${unchangedBlob} ${unchangedBlob} src/cli.ts\n`;

describe('recordReview', () => {
  it.effect('writes a whole-range round beside its report, with full commit IDs', () =>
    inReviewRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, wholeRangeName);

        const record = yield* recordReview({
          report,
          base: shortCommitAt(1),
          head: shortCommitAt(3),
          from: shortCommitAt(1),
          status: 'complete',
          findings: ['1', 'Unsure 1'],
        });

        const expected = {
          report: wholeRangeName,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          previous: null,
          status: 'complete',
          clean: true,
          findings: ['1', 'Unsure 1'],
          verdicts: {},
        };

        expect(record).toEqual(expected);

        expect(yield* readRecordFile(commonFolder, `${commitAt(1)}..${commitAt(3)}.json`)).toEqual(
          expected,
        );
      }),
    ),
  );

  it.effect.each([
    { case: 'the checkout is at another commit', head: commitAt(5), changes: '' },
    { case: 'the tree has a change', head: commitAt(3), changes: changedFile },
    { case: 'the tree has an untracked file', head: commitAt(3), changes: '? notes.md\n' },
  ])('records a round as not clean when $case', ({ head, changes }) =>
    inReviewRepository({ ...linearHistory, head, changes }, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, wholeRangeName);

        const record = yield* recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        });

        expect(record.clean).toBe(false);
      }),
    ),
  );

  it.effect('records a round as not clean when the checkout moves while fyr reads it', () =>
    inReviewRepository({ ...linearHistory, head: commitAt(5) }, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, wholeRangeName);

        // The checkout held commit 3 when the first call read HEAD, and commit 5 by the next call.
        const record = yield* recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        }).pipe(
          Effect.updateService(Git, (git) => ({
            run: (gitArguments, environment) =>
              gitArguments.at(-1) === 'HEAD^{commit}'
                ? Effect.succeed(`${commitAt(3)}\n`)
                : git.run(gitArguments, environment),
          })),
        );

        expect(record.clean).toBe(false);
      }),
    ),
  );

  it.effect('links an incremental round to the record whose head it reads from', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const firstReport = yield* writeReport(commonFolder, wholeRangeName);
        const nextReport = yield* writeReport(commonFolder, nextName);

        yield* recordReview({
          report: firstReport,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: ['1'],
        });

        const record = yield* recordReview({
          report: nextReport,
          base: commitAt(1),
          head: commitAt(5),
          from: commitAt(3),
          status: 'incomplete',
          findings: ['2'],
        });

        expect(record).toEqual({
          report: nextName,
          base: commitAt(1),
          head: commitAt(5),
          from: commitAt(3),
          previous: wholeRangeName,
          status: 'incomplete',
          clean: true,
          findings: ['2'],
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('links an incremental round to the one usable record beside an incomplete repeat', () =>
    inReviewRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
      Effect.gen(function* () {
        const repeatName = `${commitAt(1)}..${commitAt(3)}-2.md`;
        const firstReport = yield* writeReport(commonFolder, wholeRangeName);
        const repeatReport = yield* writeReport(commonFolder, repeatName);
        const nextReport = yield* writeReport(commonFolder, nextName);
        const firstRound = { base: commitAt(1), head: commitAt(3), from: commitAt(1) };

        yield* recordReview({
          report: firstReport,
          ...firstRound,
          status: 'complete',
          findings: ['1'],
        });

        yield* recordReview({
          report: repeatReport,
          ...firstRound,
          status: 'incomplete',
          findings: ['1'],
        });

        const record = yield* recordReview({
          report: nextReport,
          base: commitAt(1),
          head: commitAt(5),
          from: commitAt(3),
          status: 'complete',
          findings: ['2'],
        });

        expect(record.previous).toBe(wholeRangeName);
      }),
    ),
  );

  it.effect.each([
    { case: 'a repeat', suffix: '-2' },
    { case: 'a round with uncommitted changes', suffix: '-dirty' },
    { case: 'a repeat of a round with uncommitted changes', suffix: '-dirty-3' },
  ])('records the report of $case of the range', ({ suffix }) =>
    inReviewRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
      Effect.gen(function* () {
        const name = `${commitAt(1)}..${commitAt(3)}${suffix}.md`;
        const report = yield* writeReport(commonFolder, name);

        const record = yield* recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        });

        expect(record.report).toBe(name);
      }),
    ),
  );

  it.effect('records a report whose name takes 243 bytes', () =>
    inReviewRepository({ ...linearHistory, head: commitAt(3) }, (commonFolder) =>
      Effect.gen(function* () {
        const longName = `${commitAt(1)}..${commitAt(3)}-${'1'.repeat(157)}.md`;
        const report = yield* writeReport(commonFolder, longName);

        const record = yield* recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        });

        expect(Buffer.byteLength(longName)).toBe(243);
        expect(record.report).toBe(longName);

        expect(yield* readRecordFile(commonFolder, longName.replace(/\.md$/u, '.json'))).toEqual(
          record,
        );
      }),
    ),
  );

  it.effect('fails with the git failure when git cannot read a commit name', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, wholeRangeName);

        const gitFailure = new GitCommandError({
          message: 'fatal: bad object',
          exitStatus: 128,
          isToolMissing: false,
        });

        const recording = recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        }).pipe(
          Effect.updateService(Git, (git) => ({
            run: (gitArguments, environment) =>
              gitArguments[0] === 'rev-parse' && gitArguments[1] === '--verify'
                ? Effect.fail(gitFailure)
                : git.run(gitArguments, environment),
          })),
        );

        expect(yield* Effect.result(recording)).toEqual(Result.fail(gitFailure));
        expect(yield* listReviewFiles(commonFolder)).toEqual([wholeRangeName]);
      }),
    ),
  );

  it.effect('writes the record through a part file that no planted link can name', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const report = yield* writeReport(commonFolder, wholeRangeName);
        const target = join(commonFolder, 'target.txt');
        const recordFile = join(findReviewFolder(commonFolder), wholeRecordName);

        yield* fileSystem.writeFileString(target, 'planted\n');
        yield* fileSystem.symlink(target, `${recordFile}.part`);

        yield* recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        });

        expect(yield* fileSystem.readFileString(target)).toBe('planted\n');
        expect(yield* fileSystem.readLink(`${recordFile}.part`)).toBe(target);

        expect(yield* readRecordFile(commonFolder, wholeRecordName)).toMatchObject({
          report: wholeRangeName,
        });
      }),
    ),
  );

  it.effect('removes the part file when the record cannot take its place', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, wholeRangeName);
        const renameFailure = failFileCall('rename', report, 'ENOSPC: no space left on device');

        const recording = recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: [],
        }).pipe(
          Effect.updateService(FileSystem.FileSystem, (files) => ({
            ...files,
            rename: () => Effect.fail(renameFailure),
          })),
        );

        expect(yield* Effect.result(recording)).toEqual(Result.fail(renameFailure));
        expect(yield* listReviewFiles(commonFolder)).toEqual([wholeRangeName]);
      }),
    ),
  );
});

const decodeVerdicts = Schema.decodeUnknownSync(Schema.fromJsonString(verdictsFile));

describe('recordVerdicts', () => {
  it.effect('adds verdicts to the record, with the full ID of each fixed commit', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        const record = yield* recordVerdicts({
          report,
          verdicts: {
            '1': { verdict: 'fixed', commit: shortCommitAt(4) },
            'Unsure 1': { verdict: 'incorrect' },
          },
        });

        const expected = {
          report: nextName,
          base: commitAt(1),
          head: commitAt(5),
          from: commitAt(3),
          previous: wholeRangeName,
          status: 'complete',
          clean: true,
          findings: ['Unsure 1'],
          verdicts: {
            '1': { verdict: 'fixed', commit: commitAt(4) },
            'Unsure 1': { verdict: 'incorrect' },
          },
        };

        expect(record).toEqual(expected);

        expect(yield* readRecordFile(commonFolder, `${commitAt(1)}..${commitAt(5)}.json`)).toEqual(
          expected,
        );
      }),
    ),
  );

  it.effect('replaces the verdict of a finding that a later call names, and keeps the others', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        yield* recordVerdicts({
          report,
          verdicts: { '1': { verdict: 'blocked' }, '2': { verdict: 'not-worth-changing' } },
        });

        const record = yield* recordVerdicts({
          report,
          verdicts: { '1': { verdict: 'fixed', commit: commitAt(2) } },
        });

        expect(record.verdicts).toEqual({
          '1': { verdict: 'fixed', commit: commitAt(2) },
          '2': { verdict: 'not-worth-changing' },
        });
      }),
    ),
  );

  it.effect('stores the verdict of a finding whose ID is __proto__', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* writeReport(commonFolder, wholeRangeName);

        yield* recordReview({
          report,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          status: 'complete',
          findings: ['__proto__'],
        });

        // A literal `__proto__` key would set the prototype, so the verdicts come from JSON, as
        // the verdicts file gives them.
        const verdicts = decodeVerdicts('{ "__proto__": { "verdict": "incorrect" } }');
        const record = yield* recordVerdicts({ report, verdicts });
        const stored = yield* readRecordFile(commonFolder, wholeRecordName);

        expect(Object.entries(record.verdicts)).toEqual([['__proto__', { verdict: 'incorrect' }]]);

        expect(JSON.stringify(stored)).toContain(
          '"verdicts":{"__proto__":{"verdict":"incorrect"}}',
        );
      }),
    ),
  );

  it.effect('checks every fixed commit against the checkout of the first read of HEAD', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);
        let headReads = 0;

        // The checkout held commit 5 when the first call read HEAD, and commit 3 by the next call.
        const recording = recordVerdicts({
          report,
          verdicts: {
            '1': { verdict: 'fixed', commit: commitAt(2) },
            '2': { verdict: 'fixed', commit: commitAt(4) },
          },
        }).pipe(
          Effect.updateService(Git, (git) => ({
            run: (gitArguments, environment) => {
              if (gitArguments.at(-1) !== 'HEAD^{commit}') {
                return git.run(gitArguments, environment);
              }

              headReads += 1;

              const checkedOut = headReads === 1 ? commitAt(5) : commitAt(3);

              return Effect.succeed(`${checkedOut}\n`);
            },
          })),
        );

        expect(yield* Effect.result(recording)).toMatchObject(
          Result.succeed({
            verdicts: {
              '1': { verdict: 'fixed', commit: commitAt(2) },
              '2': { verdict: 'fixed', commit: commitAt(4) },
            },
          }),
        );
      }),
    ),
  );

  it.effect('refuses a fixed commit while the checkout has no commit', () =>
    inReviewRepository({ ...linearHistory, head: undefined }, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);

        const recording = recordVerdicts({
          report,
          verdicts: { '1': { verdict: 'fixed', commit: commitAt(2) } },
        });

        expect(yield* Effect.result(recording)).toEqual(
          Result.fail(
            new ReviewRefusedError({
              refusals: [
                {
                  tag: 'fixed-outside-range',
                  message:
                    `the fixed commit ${commitAt(2)} of finding "1" is not in ` +
                    `${commitAt(1)}..HEAD`,
                },
              ],
            }),
          ),
        );
      }),
    ),
  );

  it.effect('refuses a chain whose records name each other, and records no verdict', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);
        const fileSystem = yield* FileSystem.FileSystem;
        const firstRecord = join(findReviewFolder(commonFolder), wholeRecordName);

        const looped = {
          report: wholeRangeName,
          base: commitAt(1),
          head: commitAt(3),
          from: commitAt(1),
          previous: nextName,
          status: 'complete',
          clean: true,
          findings: ['1', '2'],
          verdicts: {},
        };

        yield* fileSystem.writeFileString(firstRecord, JSON.stringify(looped));

        const recording = recordVerdicts({ report, verdicts: { '1': { verdict: 'blocked' } } });

        expect(yield* Effect.result(recording)).toEqual(
          Result.fail(
            new ReviewRefusedError({
              refusals: [
                {
                  tag: 'broken-chain',
                  message:
                    `the chain of "${nextName}" returns to "${nextName}"; ` +
                    'record a whole-range round',
                },
              ],
            }),
          ),
        );

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );

  it.effect('refuses a chain with a gap, and records no verdict', () =>
    inReviewRepository(linearHistory, (commonFolder) =>
      Effect.gen(function* () {
        const report = yield* recordTwoRounds(commonFolder);
        const fileSystem = yield* FileSystem.FileSystem;

        yield* fileSystem.remove(join(findReviewFolder(commonFolder), wholeRecordName));

        const recording = recordVerdicts({
          report,
          verdicts: { 'Unsure 1': { verdict: 'incorrect' } },
        });

        expect(yield* Effect.result(recording)).toEqual(
          Result.fail(
            new ReviewRefusedError({
              refusals: [
                {
                  tag: 'broken-chain',
                  message:
                    `the chain of "${nextName}" needs the record of "${wholeRangeName}", which does ` +
                    'not exist or ends at another commit than the round after it reads from; ' +
                    'record a whole-range round',
                },
              ],
            }),
          ),
        );

        expect(yield* readRecordFile(commonFolder, nextRecordName)).toMatchObject({
          verdicts: {},
        });
      }),
    ),
  );
});
