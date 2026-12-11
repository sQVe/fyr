import {
  describePlanned,
  describePushCommand,
  describePushHeader,
  describeSent,
  toUnicodeEscape,
} from '../../publish/publish.ts';
import type { Preview, SendResult } from '../../publish/publish.ts';
import type { BaselineThread } from './baseline.ts';
import { diffLines } from './diff.ts';
import type { CheckedWrite } from './targets.ts';

// A value from GitHub or Git that a header line names. It may hold a line break, so every control
// character is escaped here to keep it on its header line.
const escapeValue = (value: string): string => value.replaceAll(/\p{Cc}/gu, toUnicodeEscape);

const placeThread = (thread: BaselineThread): string => {
  const path = escapeValue(thread.path);
  const place = thread.line === null ? path : `${path}:${thread.line}`;

  return `${escapeValue(thread.id)} ${place}`;
};

const describeHeader = (write: CheckedWrite, state: string): string => {
  if (write.kind === 'push') {
    return describePushHeader(write, state);
  }

  if (write.kind === 'body') {
    return `Body: ${state}`;
  }

  if (write.kind === 'rerun') {
    const { runId, jobId, name } = write.check;

    return `Rerun: ${state} run ${runId} job ${jobId} ${escapeValue(name)}`;
  }

  if (write.kind === 'reply') {
    return `Reply: ${state} ${placeThread(write.thread)}`;
  }

  if (write.kind === 'summaryComment') {
    return `Summary comment: ${state}`;
  }

  return `Resolve: ${state} ${placeThread(write.thread)}`;
};

const describeContent = (write: CheckedWrite): string[] => {
  if (write.kind === 'push') {
    return [describePushCommand(write)];
  }

  if (write.kind === 'body') {
    return diffLines(write.from, write.to);
  }

  if (write.kind === 'reply' || write.kind === 'summaryComment') {
    return write.body.split('\n');
  }

  return [];
};

export const describePreview = (preview: Preview<CheckedWrite>): string =>
  describePlanned(preview, { describeHeader, describeContent });

export const describeReports = (result: SendResult<CheckedWrite>): string =>
  describeSent(result, describeHeader);
