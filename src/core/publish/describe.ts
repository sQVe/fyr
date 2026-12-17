import type { Preview } from './publish.ts';
import type { CheckedPush } from './push.ts';
import type { SendResult } from './send.ts';
import type { WriteState } from './targets.ts';

// How one command prints each of its writes.
interface WriteLines<Write> {
  // The first line of a write names its state, or its outcome, before anything else.
  describeHeader: (write: Write, state: string) => string;
  // The lines after the header, each behind two spaces, hold what the write sends in full.
  describeContent: (write: Write) => string[];
}

const hexadecimalRadix = 16;
const unicodeEscapeWidth = 4;

const toUnicodeEscape = (character: string): string => {
  const code = character.charCodeAt(0);
  const hex = code.toString(hexadecimalRadix).padStart(unicodeEscapeWidth, '0');

  return `\\u${hex}`;
};

const escapeControls = (text: string): string =>
  text.replaceAll(/(?![\n\t])\p{Cc}/gu, toUnicodeEscape);

// A value from GitHub or Git that fills part of a line. It may hold a line break, so every control
// character is escaped here to keep it on its line.
export const escapeValue = (value: string): string => value.replaceAll(/\p{Cc}/gu, toUnicodeEscape);

export const indent = (lines: string[]): string[] => lines.map((line) => `  ${line}`);

const describePushKind = ({ push, isForcePush }: CheckedPush): string => {
  if (push.lease === null) {
    return 'new-branch';
  }

  return isForcePush ? 'force-push' : 'fast-forward';
};

export const describePushHeader = (write: CheckedPush, state: string): string =>
  `Push: ${state} ${describePushKind(write)}`;

export const describePushCommand = ({ push }: CheckedPush): string =>
  `git ${push.gitArguments.join(' ')}`;

export const describePlanned = <Write extends { state: WriteState }>(
  preview: Preview<Write>,
  { describeHeader, describeContent }: WriteLines<Write>,
): string => {
  const writes = preview.writes.flatMap((write) => [
    describeHeader(write, write.state),
    ...indent(describeContent(write)),
  ]);

  const { repository, notes = [] } = preview;
  const repositoryLines = repository === undefined ? [] : [`Repository: ${repository}`];
  const url = preview.url ?? 'none yet';

  const lines = [
    ...repositoryLines,
    `Pull request: ${url}`,
    ...notes,
    ...writes,
    `Digest: ${preview.digest}`,
  ];

  return escapeControls(`${lines.join('\n')}\n`);
};

// The notes describe what the writes send, so a run that stopped before it sent anything prints
// none.
const isNothingSent = <Write>(result: SendResult<Write>): boolean =>
  result.outcome === 'halted' && result.reports.every(({ outcome }) => outcome === 'not sent');

// One line per write with its outcome, then the reason of a stop, or `closingLines`, then the notes.
// A run can stop after a write landed, so a stop prints the notes too.
export const describeSent = <Write>(
  result: SendResult<Write> & { notes?: string[] },
  describeHeader: WriteLines<Write>['describeHeader'],
  closingLines: string[] = [],
): string => {
  const lines = result.reports.map(({ write, outcome }) => describeHeader(write, outcome));

  if (result.outcome === 'halted') {
    lines.push(`Stopped: ${result.reason}`);
  } else {
    lines.push(...closingLines);
  }

  if (!isNothingSent(result)) {
    lines.push(...(result.notes ?? []));
  }

  return escapeControls(`${lines.join('\n')}\n`);
};
