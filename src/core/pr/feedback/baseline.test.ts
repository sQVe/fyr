import { describe, expect, test } from 'vitest';

import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
import { readDocumentText } from '../../../../tests/feedbackPublish.ts';
import {
  account,
  actionsCheckRun,
  appCheckRun,
  bot,
  conversationComment,
  page,
  reviewComment,
  reviewSummary,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import { head, pullRequestId, pullRequestUrl } from '../../../../tests/pullRequestResponse.ts';
import { parseBaseline } from './baseline.ts';

type JsonRecord = Record<string, unknown>;

const jobId = 146_144_666_842;

const gitHub: FeedbackGitHub = {
  threads: [
    reviewThread(
      'thread-1',
      page([
        reviewComment('comment-1', bot('copilot')),
        { ...reviewComment('comment-2', account('sQVe')), lastEditedAt: 'edit-time' },
      ]),
      { line: null },
    ),
    reviewThread('thread-2', page([reviewComment('comment-3', account('octocat'))]), {
      isResolved: true,
    }),
  ],
  comments: [
    conversationComment('comment-4', account('octocat')),
    conversationComment('comment-5', null),
  ],
  reviews: [reviewSummary('review-1', account('octocat'), 'Please split the read.')],
  checks: [actionsCheckRun('Check', 'FAILURE'), appCheckRun('Scan', 'FAILURE')],
  logs: { [jobId]: 'Check\tTest\tAssertionError\n' },
};

// The document as `fyr pr feedback --json` prints it, read back as a file is.
const readDocument = (): JsonRecord => JSON.parse(readDocumentText(gitHub)) as JsonRecord;

const change = (path: (string | number)[], value: unknown): JsonRecord => {
  const document = readDocument();
  const owner = path.slice(0, -1).reduce<unknown>((at, key) => (at as JsonRecord)[key], document);

  (owner as JsonRecord)[String(path.at(-1))] = value;

  return document;
};

describe('parseBaseline', () => {
  test('keeps what publish compares of a document that the read printed', () => {
    expect(parseBaseline(readDocument())).toEqual({
      pullRequest: {
        number: 30,
        id: pullRequestId,
        url: pullRequestUrl,
        headRefName: 'feat/read',
        headRefOid: head,
        headRepositoryUrl: 'https://github.com/sQVe/fyr',
        body: 'Adds the read.',
      },
      threads: [
        {
          id: 'thread-1',
          path: 'src/cli.ts',
          line: null,
          isResolved: false,
          comments: [
            { id: 'comment-1', body: 'Body of comment-1', lastEditedAt: null },
            { id: 'comment-2', body: 'Body of comment-2', lastEditedAt: 'edit-time' },
          ],
        },
        {
          id: 'thread-2',
          path: 'src/cli.ts',
          line: 12,
          isResolved: true,
          comments: [{ id: 'comment-3', body: 'Body of comment-3', lastEditedAt: null }],
        },
      ],
      comments: [
        { id: 'comment-4', body: 'Body of comment-4', lastEditedAt: null },
        { id: 'comment-5', body: 'Body of comment-5', lastEditedAt: null },
      ],
      reviews: [{ id: 'review-1', body: 'Please split the read.', lastEditedAt: null }],
      checks: [{ name: 'Check', runId: 47_669_376_169, jobId, attempt: 2, headSha: head }],
    });
  });

  test('reads a document whose head repository is gone', () => {
    const document = change(['pullRequest', 'headRepositoryUrl'], null);

    expect(parseBaseline(document).pullRequest.headRepositoryUrl).toBeNull();
  });

  const refusals: [unknown, string][] = [
    [[], 'document is not an object'],
    [change(['pullRequest'], undefined), 'document.pullRequest is missing'],
    [change(['pullRequest', 'number'], '30'), 'document.pullRequest.number is not a number'],
    [change(['pullRequest', 'id'], 30), 'document.pullRequest.id is not a string'],
    [change(['pullRequest', 'url'], null), 'document.pullRequest.url is not a string'],
    [change(['pullRequest', 'headRefName'], 1), 'document.pullRequest.headRefName is not a string'],
    [change(['pullRequest', 'headRefOid'], 1), 'document.pullRequest.headRefOid is not a string'],
    [
      change(['pullRequest', 'headRepositoryUrl'], undefined),
      'document.pullRequest.headRepositoryUrl is missing',
    ],
    [
      change(['pullRequest', 'headRepositoryUrl'], 1),
      'document.pullRequest.headRepositoryUrl is not a string',
    ],
    [change(['pullRequest', 'body'], null), 'document.pullRequest.body is not a string'],
    [change(['threads'], {}), 'document.threads is not a list'],
    [change(['threads', 1], 'thread-2'), 'document.threads[1] is not an object'],
    [change(['threads', 1, 'id'], 2), 'document.threads[1].id is not a string'],
    [change(['threads', 0, 'path'], null), 'document.threads[0].path is not a string'],
    [change(['threads', 0, 'line'], '12'), 'document.threads[0].line is not a number'],
    [change(['threads', 0, 'isResolved'], 'no'), 'document.threads[0].isResolved is not a boolean'],
    [change(['threads', 0, 'isResolved'], undefined), 'document.threads[0].isResolved is missing'],
    [change(['threads', 0, 'comments'], null), 'document.threads[0].comments is not a list'],
    [
      change(['threads', 0, 'comments', 1, 'id'], null),
      'document.threads[0].comments[1].id is not a string',
    ],
    [
      change(['threads', 0, 'comments', 1, 'body'], 1),
      'document.threads[0].comments[1].body is not a string',
    ],
    [
      change(['threads', 0, 'comments', 1, 'lastEditedAt'], 1),
      'document.threads[0].comments[1].lastEditedAt is not a string',
    ],
    [change(['comments'], undefined), 'document.comments is missing'],
    [change(['comments', 1, 'id'], 5), 'document.comments[1].id is not a string'],
    [change(['failingChecks'], 'none'), 'document.failingChecks is not a list'],
    [change(['failingChecks', 0, 'kind'], undefined), 'document.failingChecks[0].kind is missing'],
    [
      change(['failingChecks', 1, 'kind'], 'status'),
      'document.failingChecks[1].kind is not actions or other',
    ],
    [change(['failingChecks', 0, 'name'], null), 'document.failingChecks[0].name is not a string'],
    [
      change(['failingChecks', 0, 'runId'], '47'),
      'document.failingChecks[0].runId is not a number',
    ],
    [
      change(['failingChecks', 0, 'jobId'], null),
      'document.failingChecks[0].jobId is not a number',
    ],
    [
      change(['failingChecks', 0, 'attempt'], undefined),
      'document.failingChecks[0].attempt is missing',
    ],
    [
      change(['failingChecks', 0, 'headSha'], 1),
      'document.failingChecks[0].headSha is not a string',
    ],
  ];

  test.each(refusals.map(([document, message]) => ({ document, message })))(
    'refuses a document where $message',
    ({ document, message }) => {
      expect(() => parseBaseline(document)).toThrow(new Error(message));
    },
  );
});
