import {
  describePlanned,
  describePushCommand,
  describePushHeader,
  describeSent,
  indent,
} from '../../publish/publish.ts';
import type { Preview, SentResult } from '../../publish/publish.ts';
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
      ...(write.title === undefined ? [] : ['title']),
      ...(write.body === undefined ? [] : ['body']),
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
    return [describePushCommand(write)];
  }

  if (write.kind === 'create' || write.kind === 'edit') {
    return describeText(write.title, write.body);
  }

  return [];
};

export const describePreview = (preview: Preview<PublishWrite>): string =>
  describePlanned(preview, { describeHeader, describeContent });

export const describeReports = (result: SentResult<PublishWrite>): string => {
  const closingLines = [
    ...(result.url === undefined ? [] : [`Pull request: ${result.url}`]),
    ...(result.notes ?? []),
  ];

  return describeSent(result, describeHeader, closingLines);
};
