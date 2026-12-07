import type { BaselineThread } from './feedbackBaseline.ts';
import { diffLines } from './feedbackDiff.ts';
import type { PublishMode } from './feedbackPlan.ts';
import type { CheckedWrite, Problem } from './feedbackPreflight.ts';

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

// The first line of a write names its state before anything else. The lines after it, each behind
// two spaces, hold what the write sends in full.
const describeWrite = (write: CheckedWrite): string[] => {
  const { state } = write;

  if (write.kind === 'push') {
    const kind = write.isForcePush ? 'force-push' : 'fast-forward';

    return [`Push: ${state} ${kind}`, ...indent([`git ${write.gitArguments.join(' ')}`])];
  }

  if (write.kind === 'body') {
    return [`Body: ${state}`, ...indent(diffLines(write.from, write.to))];
  }

  if (write.kind === 'rerun') {
    const { runId, jobId, name } = write.check;

    return [`Rerun: ${state} run ${runId} job ${jobId} ${escapeValue(name)}`];
  }

  if (write.kind === 'reply') {
    return [`Reply: ${state} ${placeThread(write.thread)}`, ...indent(write.body.split('\n'))];
  }

  if (write.kind === 'summaryComment') {
    return [`Summary comment: ${state}`, ...indent(write.body.split('\n'))];
  }

  return [`Resolve: ${state} ${placeThread(write.thread)}`];
};

export const describePreview = (preview: Preview): string => {
  const lines = [
    `Pull request: ${preview.url}`,
    `Mode: ${preview.mode}`,
    ...preview.writes.flatMap(describeWrite),
    `Digest: ${preview.digest}`,
  ];

  const text = `${lines.join('\n')}\n`;

  return text.replaceAll(/(?![\n\t])\p{Cc}/gu, toUnicodeEscape);
};

const problemLabels: Record<Problem['kind'], string> = { drift: 'Drift', refused: 'Refused' };

export const describeProblems = (problems: Problem[]): string =>
  problems.map((problem) => `${problemLabels[problem.kind]}: ${problem.text}\n`).join('');
