import { join } from 'node:path';

import { Effect, FileSystem, Schema } from 'effect';
import type { PlatformError } from 'effect/PlatformError';

import { readFailedLog } from '../gh/gh.ts';
import type { Gh, GhCommandError, Repository } from '../gh/gh.ts';

type ReadLogFailure = GhCommandError | PlatformError;

type ReadLogServices = Gh | FileSystem.FileSystem;

export type ReadLog = (
  jobId: number,
  attempt: number,
) => Effect.Effect<FeedbackLog, ReadLogFailure, ReadLogServices>;

export const feedbackLogSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal('available'),
    tail: Schema.String,
    isCut: Schema.Boolean,
    path: Schema.String,
  }),
  Schema.Struct({
    state: Schema.Literal('unavailable'),
    reason: Schema.String,
  }),
]);

type FeedbackLog = typeof feedbackLogSchema.Type;

const splitLines = (text: string): string[] => {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;

  return body.split('\n');
};

// A failed log can hold megabytes, and its cause is most often near its end.
const tailLineCount = 200;

const logFolderPrefix = 'fyr-pr-feedback-';

// Returns a function that reads the failed log of a job. It keeps the end of the log for the
// document and writes the whole log to a file. The folder of those files is made in
// `temporaryFolder` for the first log, so a read without any log leaves no folder behind.
export const makeLogReader = (repository: Repository, temporaryFolder: string): ReadLog => {
  let folder: string | undefined;

  const findFolder = Effect.fn('findFolder')(function* (): Effect.fn.Return<
    string,
    PlatformError,
    FileSystem.FileSystem
  > {
    if (folder !== undefined) {
      return folder;
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const options = { directory: temporaryFolder, prefix: logFolderPrefix };
    const madeFolder = yield* fileSystem.makeTempDirectory(options);

    folder = madeFolder;

    return madeFolder;
  });

  return Effect.fn('readLog')(function* (
    jobId: number,
    attempt: number,
  ): Effect.fn.Return<FeedbackLog, ReadLogFailure, ReadLogServices> {
    const log = yield* readFailedLog(repository, { jobId, attempt });

    if (log.outcome === 'unavailable') {
      return { state: 'unavailable', reason: log.message };
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const logFolder = yield* findFolder();
    const path = join(logFolder, `job-${jobId}.log`);
    const lines = splitLines(log.text);

    yield* fileSystem.writeFileString(path, log.text);

    return {
      state: 'available',
      tail: lines.slice(-tailLineCount).join('\n'),
      isCut: lines.length > tailLineCount,
      path,
    };
  });
};
