import { describe, expect, test } from 'vitest';

import { isPermissionCall, isRunsCall, makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import type { FeedbackGitHub } from '../../../../tests/feedbackGh.ts';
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
import {
  baseHead,
  head,
  pullRequestId,
  pullRequestUrl,
} from '../../../../tests/pullRequestResponse.ts';
import { readFeedback } from './feedback.ts';

const read = (gitHub: FeedbackGitHub, calls: string[][] = []) =>
  readFeedback(30, {
    runGh: makeFeedbackGh(gitHub, calls),
    makeLogFolder: () => '/logs',
    writeFile: () => undefined,
  });

describe('readFeedback', () => {
  test('builds one document with the pull request, its discussion and its failing checks', () => {
    const reply = { ...reviewComment('comment-2', account('sQVe')), lastEditedAt: 'edit-time' };

    const document = read({
      threads: [
        reviewThread('thread-1', page([reviewComment('comment-1', bot('copilot')), reply])),
      ],
      reviews: [reviewSummary('review-1', account('octocat'), 'Two points.')],
      comments: [conversationComment('comment-3', account('octocat'))],
      checks: [appCheckRun('Scan', 'FAILURE')],
      permissions: { sQVe: 'admin', octocat: 'write' },
    });

    expect(document).toEqual({
      pullRequest: {
        number: 30,
        id: pullRequestId,
        url: pullRequestUrl,
        state: 'open',
        isDraft: false,
        author: 'sQVe',
        viewer: 'sQVe',
        baseRefName: 'main',
        baseHead,
        headRefName: 'feat/read',
        headRefOid: head,
        headRepositoryUrl: 'https://github.com/sQVe/fyr',
        isCrossRepository: false,
        mergeable: 'MERGEABLE',
        body: 'Adds the read.',
      },
      threads: [
        {
          id: 'thread-1',
          path: 'src/cli.ts',
          line: 12,
          isResolved: false,
          isOutdated: false,
          lastCommentAuthor: 'sQVe',
          comments: [
            {
              id: 'comment-1',
              author: 'copilot',
              authorKind: 'bot',
              body: 'Body of comment-1',
              createdAt: '2026-12-06T07:53:15Z',
              lastEditedAt: null,
            },
            {
              id: 'comment-2',
              author: 'sQVe',
              authorKind: 'admin',
              body: 'Body of comment-2',
              createdAt: '2026-12-06T07:53:15Z',
              lastEditedAt: 'edit-time',
            },
          ],
        },
      ],
      reviews: [
        {
          id: 'review-1',
          author: 'octocat',
          authorKind: 'write',
          state: 'COMMENTED',
          body: 'Two points.',
          lastEditedAt: null,
        },
      ],
      comments: [
        { id: 'comment-3', author: 'octocat', body: 'Body of comment-3', lastEditedAt: null },
      ],
      failingChecks: [{ kind: 'other', name: 'Scan', link: 'https://checks.example/Scan' }],
    });
  });

  test('keeps only the submitted reviews that have a summary', () => {
    const document = read({
      reviews: [
        reviewSummary('review-1', account('octocat'), 'Two points.'),
        reviewSummary('review-2', account('octocat'), ''),
        reviewSummary('review-3', account('octocat'), ' \n '),
        { ...reviewSummary('review-4', account('sQVe'), 'A draft.'), state: 'PENDING' },
      ],
    });

    expect(document.reviews.map((review) => review.id)).toEqual(['review-1']);
  });

  test('keeps a resolved thread and says that it is resolved', () => {
    const comments = page([reviewComment('comment-1', account('octocat'))]);

    const document = read({
      threads: [
        reviewThread('thread-1', comments),
        reviewThread('thread-2', comments, { isResolved: true }),
      ],
    });

    expect(document.threads.map((thread) => [thread.id, thread.isResolved])).toEqual([
      ['thread-1', false],
      ['thread-2', true],
    ]);
  });

  test('reads a deleted author as null with the kind other, also for the last comment', () => {
    const document = read({
      threads: [
        reviewThread(
          'thread-1',
          page([reviewComment('comment-1', account('sQVe')), reviewComment('comment-2', null)]),
          { isOutdated: true, line: null },
        ),
      ],
      reviews: [reviewSummary('review-1', null, 'Two points.')],
      comments: [conversationComment('comment-3', null)],
    });

    const [thread] = document.threads;

    expect({
      line: thread?.line,
      isOutdated: thread?.isOutdated,
      lastCommentAuthor: thread?.lastCommentAuthor,
      threadAuthors: thread?.comments.map((comment) => [comment.author, comment.authorKind]),
      reviewAuthors: document.reviews.map((review) => [review.author, review.authorKind]),
      commentAuthors: document.comments.map((comment) => comment.author),
    }).toEqual({
      line: null,
      isOutdated: true,
      lastCommentAuthor: null,
      threadAuthors: [
        ['sQVe', 'other'],
        [null, 'other'],
      ],
      reviewAuthors: [[null, 'other']],
      commentAuthors: [null],
    });
  });

  test('reads what a pull request has lost as null', () => {
    const document = read({ details: { author: null, baseRef: null, headRepository: null } });

    expect(document.pullRequest).toMatchObject({
      author: null,
      baseHead: null,
      headRepositoryUrl: null,
    });
  });

  test('asks for the permission of a login once for its comments and reviews', () => {
    const calls: string[][] = [];

    read(
      {
        threads: [
          reviewThread('thread-1', page([reviewComment('comment-1', account('octocat'))])),
          reviewThread('thread-2', page([reviewComment('comment-2', account('octocat'))])),
        ],
        reviews: [reviewSummary('review-1', account('octocat'), 'Two points.')],
      },
      calls,
    );

    expect(calls.filter(isPermissionCall)).toEqual([
      ['api', 'repos/sQVe/fyr/collaborators/octocat/permission'],
    ]);
  });

  test('compares a failing check with the base branch of the pull request', () => {
    const calls: string[][] = [];

    read(
      { details: { baseRefName: 'release/1.x' }, checks: [actionsCheckRun('Check', 'FAILURE')] },
      calls,
    );

    const branches = calls.filter(isRunsCall).map((ghArguments) => ghArguments[5]);

    expect(branches).toEqual(['branch=release/1.x']);
  });

  test('names the author of the last of three comments as the last author of a thread', () => {
    const comments = page([
      reviewComment('comment-1', account('octocat')),
      reviewComment('comment-2', account('sQVe')),
      reviewComment('comment-3', bot('copilot')),
    ]);

    const document = read({ threads: [reviewThread('thread-1', comments)] });

    expect(document.threads.map((thread) => thread.lastCommentAuthor)).toEqual(['copilot']);
  });
});
