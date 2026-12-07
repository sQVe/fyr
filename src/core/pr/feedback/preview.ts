import type { BaselineThread } from './baseline.ts';
import { diffLines } from './diff.ts';
import type { PublishMode } from './plan.ts';
import type { CheckedWrite, Problem } from './preflight.ts';
import type { SendResult, WriteReport } from './send.ts';

// A plan whose every target holds, with the digest that a later publish must be given.
export interface Preview {
  url: string;
  mode: PublishMode;
  writes: CheckedWrite[];
  digest: string;
}

const hexadecimalRadix = 16;
const unicodeEscapeWidth = 4;

const toUnicodeEscape = (character: string): string => {
  const code = character.charCodeAt(0);
  const hex = code.toString(hexadecimalRadix).padStart(unicodeEscapeWidth, '0');

  return `\\u${hex}`;
};

// A value from GitHub or Git that a header line names. It may hold a line break, so every control
// character is escaped here to keep it on its header line.
const escapeValue = (value: string): string => value.replaceAll(/\p{Cc}/gu, toUnicodeEscape);

const indent = (lines: string[]): string[] => lines.map((line) => `  ${line}`);

const placeThread = (thread: BaselineThread): string => {
  const path = escapeValue(thread.path);
  const place = thread.line === null ? path : `${path}:${thread.line}`;

  return `${escapeValue(thread.id)} ${place}`;
};

// The first line of a write names its state, or its outcome, before anything else.
const describeHeader = (write: CheckedWrite, state: string): string => {
  if (write.kind === 'push') {
    const kind = write.isForcePush ? 'force-push' : 'fast-forward';

    return `Push: ${state} ${kind}`;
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

// The lines after the header of a write, each behind two spaces, hold what the write sends in full.
const describeContent = (write: CheckedWrite): string[] => {
  if (write.kind === 'push') {
    return [`git ${write.push.gitArguments.join(' ')}`];
  }

  if (write.kind === 'body') {
    return diffLines(write.from, write.to);
  }

  if (write.kind === 'reply' || write.kind === 'summaryComment') {
    return write.body.split('\n');
  }

  return [];
};

const describeWrite = (write: CheckedWrite): string[] => [
  describeHeader(write, write.state),
  ...indent(describeContent(write)),
];

const escapeControls = (text: string): string =>
  text.replaceAll(/(?![\n\t])\p{Cc}/gu, toUnicodeEscape);

export const describePreview = (preview: Preview): string => {
  const lines = [
    `Pull request: ${preview.url}`,
    `Mode: ${preview.mode}`,
    ...preview.writes.flatMap(describeWrite),
    `Digest: ${preview.digest}`,
  ];

  return escapeControls(`${lines.join('\n')}\n`);
};

const describeReport = ({ write, outcome }: WriteReport): string => describeHeader(write, outcome);

// One line per write with its outcome, and the reason of a stop last.
export const describeReports = (result: SendResult): string => {
  const lines = result.reports.map(describeReport);

  if (result.outcome === 'halted') {
    lines.push(`Stopped: ${result.reason}`);
  }

  return escapeControls(`${lines.join('\n')}\n`);
};

const problemLabels: Record<Problem['kind'], string> = { drift: 'Drift', refused: 'Refused' };

export const describeProblems = (problems: Problem[]): string =>
  problems.map((problem) => `${problemLabels[problem.kind]}: ${problem.text}\n`).join('');
