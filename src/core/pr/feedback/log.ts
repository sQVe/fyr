import { join } from 'node:path';

import { readFailedLogSync } from '../gh/gh.ts';
import type { Repository, RunGh } from '../gh/gh.ts';

export type FeedbackLog =
  | { state: 'available'; tail: string; isCut: boolean; path: string }
  | { state: 'unavailable'; reason: string };

export interface LogEffects {
  runGh: RunGh;
  // Makes a new folder for the logs of one read and returns its path.
  makeLogFolder: () => string;
  writeFile: (path: string, text: string) => void;
}

export type ReadLog = (jobId: number, attempt: number) => FeedbackLog;

const splitLines = (text: string): string[] => {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;

  return body.split('\n');
};

// A failed log can hold megabytes, and its cause is most often near its end.
const tailLineCount = 200;

// Returns a function that reads the failed log of a job. It keeps the end of the log for the
// document and writes the whole log to a file. The folder of those files is made for the first
// log, so a read without any log leaves no folder behind.
export const makeLogReader = (repository: Repository, effects: LogEffects): ReadLog => {
  let folder: string | undefined;

  return (jobId, attempt) => {
    const log = readFailedLogSync(repository, { jobId, attempt }, effects.runGh);

    if (log.outcome === 'unavailable') {
      return { state: 'unavailable', reason: log.message };
    }

    folder ??= effects.makeLogFolder();

    const path = join(folder, `job-${jobId}.log`);
    const lines = splitLines(log.text);

    effects.writeFile(path, log.text);

    return {
      state: 'available',
      tail: lines.slice(-tailLineCount).join('\n'),
      isCut: lines.length > tailLineCount,
      path,
    };
  };
};
