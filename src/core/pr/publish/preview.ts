import {
  describePlanned,
  describePushCommand,
  describePushHeader,
  describeSent,
  indent,
} from '../../publish/publish.ts';
import type { Preview, SentResult } from '../../publish/publish.ts';
import { hideCredentials } from './text.ts';
import type { PublishWrite } from './writes.ts';

const describeHeader = (write: PublishWrite, state: string): string => {
  if (write.kind === 'push') {
    return describePushHeader(write, state);
  }

  if (write.kind === 'create') {
    const status = write.isDraft ? 'draft' : 'ready';

    return `Create: ${state} ${status} ${write.head} into ${write.base}`;
  }

  if (write.kind === 'edit') {
    const parts = [
      ...(write.isTitleChanged ? ['title'] : []),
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

const describeContent = (write: PublishWrite): string[] => {
  if (write.kind === 'push') {
    return [hideCredentials(describePushCommand(write))];
  }

  if (write.kind === 'create') {
    return describeText(write.title, write.body);
  }

  if (write.kind === 'edit') {
    const title = write.isTitleChanged ? write.title : undefined;
    const body = write.isBodyChanged ? write.body : undefined;

    return describeText(title, body);
  }

  return [];
};

export const describePreview = (preview: Preview<PublishWrite>): string =>
  describePlanned(preview, { describeHeader, describeContent });

export const describeReports = (result: SentResult<PublishWrite>): string => {
  const closingLines = result.url === undefined ? [] : [`Pull request: ${result.url}`];

  const shown =
    result.outcome === 'halted' ? { ...result, reason: hideCredentials(result.reason) } : result;

  return describeSent(shown, describeHeader, closingLines);
};
