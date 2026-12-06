import { describe, expect, test } from 'vitest';

import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { makeLogReader } from './feedbackLog.ts';

interface WrittenFile {
  path: string;
  text: string;
}

const numberLines = (count: number): string[] =>
  Array.from({ length: count }, (_unused, index) => `line ${index + 1}`);

const makeReader = (gitHub: FeedbackGitHub) => {
  const files: WrittenFile[] = [];
  let folderCount = 0;

  const readLog = makeLogReader(repository, {
    runGh: makeFeedbackGh(gitHub),
    makeLogFolder: () => {
      folderCount += 1;

      return `/logs-${folderCount}`;
    },
    writeFile: (path, text) => {
      files.push({ path, text });
    },
  });

  return { readLog, files, countFolders: () => folderCount };
};

describe('makeLogReader', () => {
  test('keeps a log of 200 lines whole and writes it to a file', () => {
    const tail = numberLines(200).join('\n');
    const text = `${tail}\n`;
    const { readLog, files } = makeReader({ logs: { 7: text } });

    const log = readLog(7, 1);

    expect({ log, files }).toEqual({
      log: {
        state: 'available',
        tail,
        isCut: false,
        path: '/logs-1/job-7.log',
      },
      files: [{ path: '/logs-1/job-7.log', text }],
    });
  });

  test('keeps the last 200 lines of a longer log, marks it as cut and writes all of it', () => {
    const text = numberLines(201).join('\n');
    const tail = numberLines(201).slice(1).join('\n');
    const { readLog, files } = makeReader({ logs: { 7: text } });

    const log = readLog(7, 1);

    expect({ log, files }).toEqual({
      log: {
        state: 'available',
        tail,
        isCut: true,
        path: '/logs-1/job-7.log',
      },
      files: [{ path: '/logs-1/job-7.log', text }],
    });
  });

  test('reports a log that gh cannot serve with the message of gh, and writes nothing', () => {
    const { readLog, files, countFolders } = makeReader({});

    const log = readLog(7, 1);

    expect({ log, files, folders: countFolders() }).toEqual({
      log: { state: 'unavailable', reason: 'failed to get job: HTTP 404: Not Found (job 7)' },
      files: [],
      folders: 0,
    });
  });

  test('writes every log of a read to one folder', () => {
    const { readLog, files, countFolders } = makeReader({ logs: { 7: 'first', 8: 'second' } });

    readLog(7, 1);
    readLog(8, 1);

    expect({ paths: files.map((file) => file.path), folders: countFolders() }).toEqual({
      paths: ['/logs-1/job-7.log', '/logs-1/job-8.log'],
      folders: 1,
    });
  });
});
