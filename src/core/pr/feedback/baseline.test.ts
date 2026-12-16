import { readFileSync } from 'node:fs';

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
  runJob,
  workflowRun,
} from '../../../../tests/feedbackResponse.ts';
import { head, pullRequestId, pullRequestUrl } from '../../../../tests/pullRequestResponse.ts';
import { inputError, PublishInputError } from '../../publish/json.ts';
import { parseBaseline } from './baseline.ts';

type JsonRecord = Record<string, unknown>;

const jobId = 146_144_666_842;

const failedLog = { [jobId]: 'Check\tTest\tAssertionError\n' };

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
  logs: failedLog,
};

// The document as `fyr pr feedback --json` prints it, read back as a file is.
const readDocument = (from: FeedbackGitHub = gitHub): JsonRecord =>
  JSON.parse(readDocumentText(from)) as JsonRecord;

// A failing check whose base branch has a run with a failed job of the same name.
const foundBase: FeedbackGitHub = {
  checks: [actionsCheckRun('Check', 'FAILURE')],
  baseRuns: [workflowRun(47)],
  runJobs: { 47: [runJob(2, 'Check', 'failure')] },
  logs: { ...failedLog, 2: 'Check\tTest\tTimeout\n' },
};

const changeIn = (from: FeedbackGitHub, path: (string | number)[], value: unknown): JsonRecord => {
  const document = readDocument(from);
  const owner = path.slice(0, -1).reduce<unknown>((at, key) => (at as JsonRecord)[key], document);

  (owner as JsonRecord)[String(path.at(-1))] = value;

  return document;
};

const change = (path: (string | number)[], value: unknown): JsonRecord =>
  changeIn(gitHub, path, value);

const runAgain = 'run fyr pr feedback <pr> --json again, and write the plan from the new document';

const readFixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));

describe('parseBaseline', () => {
  test('keeps what publish compares of a document that the read printed', () => {
    expect(parseBaseline(readDocument())).toEqual({
      pullRequest: {
        number: 30,
        id: pullRequestId,
        url: pullRequestUrl,
        baseRefName: 'main',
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

  const variants: { name: string; from: FeedbackGitHub; check: JsonRecord }[] = [
    {
      name: 'a check without a base run and with a log',
      from: { checks: [actionsCheckRun('Check', 'FAILURE')], logs: failedLog },
      check: { log: { state: 'available' }, base: { state: 'no-run' } },
    },
    {
      name: 'a check without a log',
      from: { checks: [actionsCheckRun('Check', 'FAILURE')] },
      check: { log: { state: 'unavailable' } },
    },
    {
      name: 'a base run without the job',
      from: { ...foundBase, runJobs: { 47: [runJob(1, 'Lint', 'failure')] } },
      check: { base: { state: 'no-job' } },
    },
    {
      name: 'a base job that failed',
      from: foundBase,
      check: { base: { state: 'found', log: { state: 'available' } } },
    },
    {
      name: 'a base job that passed',
      from: { ...foundBase, runJobs: { 47: [runJob(2, 'Check', 'success')] } },
      check: { base: { state: 'found', log: null } },
    },
  ];

  test.each(variants)(
    'reads the whole document that the read prints, with $name',
    ({ from, check }) => {
      const document = readDocument(from);

      expect(document.failingChecks).toMatchObject([check]);
      expect(parseBaseline(document).checks).toHaveLength(1);
    },
  );

  test('reads the frozen document of version 3, with every kind of check, log and base', () => {
    const checks = parseBaseline(readFixture('document-3.json')).checks.map((check) => check.name);

    expect(checks).toEqual(['Check', 'Lint', 'Build', 'Docs']);
  });

  test('refuses the frozen document of version 1 and says to read the pull request again', () => {
    expect(() => parseBaseline(readFixture('document-1.json'))).toThrow(
      inputError(`document has the version 1, and this fyr reads only version 3; ${runAgain}`),
    );
  });

  test('refuses the frozen document of version 2 and says to read the pull request again', () => {
    expect(() => parseBaseline(readFixture('document-2.json'))).toThrow(
      inputError(`document has the version 2, and this fyr reads only version 3; ${runAgain}`),
    );
  });

  test.each([
    [['pullRequest', 'rebase'], null],
    [['pullRequest', 'checks'], null],
    [['pullRequest', 'checks'], 'skipped'],
  ])('reads a document whose %j is %j', (path, value) => {
    expect(() => parseBaseline(change(path, value))).not.toThrow();
  });

  test('reads a document whose head repository is gone', () => {
    const document = change(['pullRequest', 'headRepositoryUrl'], null);

    expect(parseBaseline(document).pullRequest.headRepositoryUrl).toBeNull();
  });

  const refusals: [unknown, string][] = [
    [[], 'document is not an object'],
    [change(['version'], undefined), `document has no version; ${runAgain}`],
    [
      change(['version'], 4),
      `document has the version 4, and this fyr reads only version 3; ${runAgain}`,
    ],
    [change(['extra'], 1), 'document has the unknown key extra'],
    [change(['pullRequest', 'extra'], 1), 'document.pullRequest has the unknown key extra'],
    [change(['threads', 0, 'extra'], 1), 'document.threads[0] has the unknown key extra'],
    [
      change(['threads', 0, 'comments', 1, 'extra'], 1),
      'document.threads[0].comments[1] has the unknown key extra',
    ],
    [
      change(['comments', 0, 'authorKind'], 'bot'),
      'document.comments[0] has the unknown key authorKind',
    ],
    [change(['reviews', 0, 'extra'], 1), 'document.reviews[0] has the unknown key extra'],
    [
      change(['failingChecks', 0, 'extra'], 1),
      'document.failingChecks[0] has the unknown key extra',
    ],
    [
      change(['failingChecks', 1, 'runId'], 1),
      'document.failingChecks[1] has the unknown key runId',
    ],
    [
      change(['failingChecks', 0, 'log', 'reason'], 'x'),
      'document.failingChecks[0].log has the unknown key reason',
    ],
    [
      change(['failingChecks', 0, 'log', 'state'], 'cut'),
      'document.failingChecks[0].log.state is not available or unavailable',
    ],
    [
      change(['failingChecks', 0, 'base', 'runId'], 47),
      'document.failingChecks[0].base has the unknown key runId',
    ],
    [
      change(['failingChecks', 0, 'base', 'state'], 'gone'),
      'document.failingChecks[0].base.state is not no-run, no-job or found',
    ],
    [
      changeIn(foundBase, ['failingChecks', 0, 'base', 'log', 'extra'], 1),
      'document.failingChecks[0].base.log has the unknown key extra',
    ],
    [change(['pullRequest'], undefined), 'document.pullRequest is missing'],
    [change(['pullRequest', 'number'], '30'), 'document.pullRequest.number is not a number'],
    [change(['pullRequest', 'id'], 30), 'document.pullRequest.id is not a string'],
    [change(['pullRequest', 'url'], null), 'document.pullRequest.url is not a string'],
    [change(['pullRequest', 'baseRefName'], 1), 'document.pullRequest.baseRefName is not a string'],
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
    [change(['pullRequest', 'rebase'], undefined), 'document.pullRequest.rebase is missing'],
    [
      change(['pullRequest', 'rebase'], 'ahead'),
      'document.pullRequest.rebase is not conflict, behind or none',
    ],
    [change(['pullRequest', 'checks'], undefined), 'document.pullRequest.checks is missing'],
    [
      change(['pullRequest', 'checks'], 'green'),
      'document.pullRequest.checks is not none, failed, pending, skipped or passed',
    ],
    [
      change(['failingChecks', 0, 'rerunnable'], undefined),
      'document.failingChecks[0].rerunnable is missing',
    ],
    [
      change(['failingChecks', 0, 'rerunnable'], 'yes'),
      'document.failingChecks[0].rerunnable is not a boolean',
    ],
    [
      change(['failingChecks', 1, 'rerunnable'], true),
      'document.failingChecks[1] has the unknown key rerunnable',
    ],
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
      expect(() => parseBaseline(document)).toThrow(PublishInputError);
      expect(() => parseBaseline(document)).toThrow(inputError(message));
    },
  );
});
