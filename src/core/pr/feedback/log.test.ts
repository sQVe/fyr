import { basename } from 'node:path';

import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { logPathIn, readWithLogs } from '../../../../tests/feedbackLogs.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { makeLogReader } from './log.ts';
import type { ReadLog } from './log.ts';

const numberLines = (count: number): string[] =>
  Array.from({ length: count }, (_unused, index) => `line ${index + 1}`);

const readLogs = <Value, Failure>(
  gitHub: FeedbackGitHub,
  read: (readLog: ReadLog) => Effect.Effect<Value, Failure, Effect.Services<ReturnType<ReadLog>>>,
) =>
  readWithLogs((temporaryFolder) => read(makeLogReader(repository, temporaryFolder))).pipe(
    withGh(makeFeedbackGh(gitHub)),
  );

describe('makeLogReader', () => {
  it.effect('keeps a log of 200 lines whole and writes it to a file', () =>
    Effect.gen(function* () {
      const tail = numberLines(200).join('\n');
      const text = `${tail}\n`;
      const read = yield* readLogs({ logs: { 7: text } }, (readLog) => readLog(7, 1));
      const path = logPathIn(read.logFolders, 7);

      expect({ log: read.value, files: read.logFiles }).toEqual({
        log: { state: 'available', tail, isCut: false, path },
        files: [{ path, text }],
      });
    }),
  );

  it.effect('keeps the last 200 lines of a longer log, marks it as cut and writes all of it', () =>
    Effect.gen(function* () {
      const text = numberLines(201).join('\n');
      const tail = numberLines(201).slice(1).join('\n');
      const read = yield* readLogs({ logs: { 7: text } }, (readLog) => readLog(7, 1));
      const path = logPathIn(read.logFolders, 7);

      expect({ log: read.value, files: read.logFiles }).toEqual({
        log: { state: 'available', tail, isCut: true, path },
        files: [{ path, text }],
      });
    }),
  );

  it.effect('reports a log that gh cannot serve with the message of gh, and writes nothing', () =>
    Effect.gen(function* () {
      const read = yield* readLogs({}, (readLog) => readLog(7, 1));

      expect({ log: read.value, files: read.logFiles, folders: read.logFolders }).toEqual({
        log: { state: 'unavailable', reason: 'failed to get job: HTTP 404: Not Found (job 7)' },
        files: [],
        folders: [],
      });
    }),
  );

  it.effect('writes every log of a read to one folder', () =>
    Effect.gen(function* () {
      const read = yield* readLogs({ logs: { 7: 'first', 8: 'second' } }, (readLog) =>
        Effect.all([readLog(7, 1), readLog(8, 1)]),
      );

      const paths = read.logFiles.map((file) => file.path);

      expect({ paths, folders: read.logFolders.length }).toEqual({
        paths: [logPathIn(read.logFolders, 7), logPathIn(read.logFolders, 8)],
        folders: 1,
      });
    }),
  );

  it.effect('names the folder of the logs after fyr pr feedback', () =>
    Effect.gen(function* () {
      const read = yield* readLogs({ logs: { 7: 'first' } }, (readLog) => readLog(7, 1));
      const names = read.logFolders.map((folder) => basename(folder));

      expect(names).toEqual([expect.stringMatching(/^fyr-pr-feedback-[^/]+$/u)]);
    }),
  );
});
