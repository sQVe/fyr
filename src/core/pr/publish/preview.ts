import type { Preview, SendResult } from '../../publish/publish.ts';
import { hideCredentials } from './text.ts';
import type { PublishWrite } from './writes.ts';

const hexadecimalRadix = 16;
const unicodeEscapeWidth = 4;

const toUnicodeEscape = (character: string): string => {
  const code = character.charCodeAt(0);
  const hex = code.toString(hexadecimalRadix).padStart(unicodeEscapeWidth, '0');

  return `\\u${hex}`;
};

const escapeControls = (text: string): string =>
  text.replaceAll(/(?![\n\t])\p{Cc}/gu, toUnicodeEscape);

const indent = (lines: string[]): string[] => lines.map((line) => `  ${line}`);

const describePushKind = ({ push, isForcePush }: PublishWrite & { kind: 'push' }): string => {
  if (push.lease === null) {
    return 'new-branch';
  }

  return isForcePush ? 'force-push' : 'fast-forward';
};

// The first line of a write names its state, or its outcome, before anything else.
const describeHeader = (write: PublishWrite, state: string): string => {
  if (write.kind === 'push') {
    return `Push: ${state} ${describePushKind(write)}`;
  }

  if (write.kind === 'create') {
    const status = write.isDraft ? 'draft' : 'ready';

    return `Create: ${state} ${status} ${write.head} into ${write.base}`;
  }

  if (write.kind === 'edit') {
    const parts = [
      ...(write.title === undefined ? [] : ['title']),
      ...(write.isBodyChanged ? ['body'] : []),
    ];

    return `Edit: ${state} ${parts.join(' ')} #${write.number}`;
  }

  const change = write.isDraft ? 'Draft' : 'Ready';

  return `${change}: ${state} #${write.number}`;
};

const describeText = (title: string | undefined, body: string | undefined): string[] => [
  ...(title === undefined ? [] : [`Title: ${title}`]),
  ...(body === undefined ? [] : ['Body:', ...indent(body.split('\n'))]),
];

// The lines after the header of a write hold what the write sends in full.
const describeContent = (write: PublishWrite): string[] => {
  if (write.kind === 'push') {
    return [hideCredentials(`git ${write.push.gitArguments.join(' ')}`)];
  }

  if (write.kind === 'create') {
    return describeText(write.title, write.body);
  }

  if (write.kind === 'edit') {
    const body = write.isBodyChanged ? write.body : undefined;

    return describeText(write.title, body);
  }

  return [];
};

const describeWrite = (write: PublishWrite): string[] => [
  describeHeader(write, write.state),
  ...indent(describeContent(write)),
];

export const describePreview = (preview: Preview<PublishWrite>): string => {
  const lines = [
    `Pull request: ${preview.url}`,
    ...preview.writes.flatMap(describeWrite),
    `Digest: ${preview.digest}`,
  ];

  return escapeControls(`${lines.join('\n')}\n`);
};

// One line per write with its outcome, then the reason of a stop, or the URL of the pull request.
export const describeReports = (
  result: SendResult<PublishWrite>,
  url: string | undefined,
): string => {
  const lines = result.reports.map(({ write, outcome }) => describeHeader(write, outcome));

  if (result.outcome === 'halted') {
    lines.push(`Stopped: ${hideCredentials(result.reason)}`);
  } else if (url !== undefined) {
    lines.push(`Pull request: ${url}`);
  }

  return escapeControls(`${lines.join('\n')}\n`);
};
