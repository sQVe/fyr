import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import {
  account,
  bot,
  conversationComment,
  makeListResponse,
  page,
  reviewSummary,
} from '../../../../tests/feedbackResponse.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { readBothWays, withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import {
  readConversationComments,
  readConversationCommentsSync,
  readReviews,
  readReviewsSync,
} from './conversation.ts';
import { GhResponseError } from './response.ts';

const target = { repository, number: 30 };

describe('readReviewsSync', () => {
  test('reads every review, from every page', () => {
    const calls: string[][] = [];

    const pages = [
      page(
        [
          reviewSummary('review-1', bot('copilot'), 'Two points.'),
          reviewSummary('review-2', account('octocat'), ''),
        ],
        'next',
      ),
      page([
        {
          ...reviewSummary('review-3', null, 'Please split this.'),
          state: 'CHANGES_REQUESTED',
          lastEditedAt: 'edit-time',
        },
      ]),
    ];

    const reviews = readReviewsSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return makeListResponse('reviews', pages[calls.length - 1] ?? page([]));
    });

    expect({ cursors: calls.map((ghArguments) => ghArguments.at(-3)), reviews }).toEqual({
      cursors: ['number=30', 'cursor=next'],
      reviews: [
        {
          id: 'review-1',
          author: { login: 'copilot', isBot: true },
          state: 'COMMENTED',
          body: 'Two points.',
          lastEditedAt: undefined,
        },
        {
          id: 'review-2',
          author: { login: 'octocat', isBot: false },
          state: 'COMMENTED',
          body: '',
          lastEditedAt: undefined,
        },
        {
          id: 'review-3',
          author: undefined,
          state: 'CHANGES_REQUESTED',
          body: 'Please split this.',
          lastEditedAt: 'edit-time',
        },
      ],
    });
  });
});

describe('readConversationCommentsSync', () => {
  test('reads each comment of the conversation, from every page', () => {
    const calls: string[][] = [];

    const pages = [
      page([conversationComment('comment-1', account('sQVe'))], 'next'),
      page([{ ...conversationComment('comment-2', null), lastEditedAt: 'edit-time' }]),
    ];

    const comments = readConversationCommentsSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return makeListResponse('comments', pages[calls.length - 1] ?? page([]));
    });

    expect({ cursors: calls.map((ghArguments) => ghArguments.at(-3)), comments }).toEqual({
      cursors: ['number=30', 'cursor=next'],
      comments: [
        { id: 'comment-1', author: 'sQVe', body: 'Body of comment-1', lastEditedAt: undefined },
        {
          id: 'comment-2',
          author: undefined,
          body: 'Body of comment-2',
          lastEditedAt: 'edit-time',
        },
      ],
    });
  });
});

const answerPages =
  (listName: string, pages: Record<string, unknown>[]) =>
  (): ((ghArguments: string[]) => string) => {
    let calls = 0;

    return () => {
      calls += 1;

      return makeListResponse(listName, pages[calls - 1] ?? page([]));
    };
  };

describe('the conversation readers on the Gh service', () => {
  it.effect('read every review, from every page, as the synchronous read does', () =>
    Effect.gen(function* () {
      const pages = [
        page([reviewSummary('review-1', bot('copilot'), 'Two points.')], 'next'),
        page([reviewSummary('review-2', null, '')]),
      ];

      const both = yield* readBothWays(
        readReviews(target),
        (runGh) => readReviewsSync(target, runGh),
        answerPages('reviews', pages),
      );

      expect(both.effect).toEqual(both.sync);
    }),
  );

  it.effect('read every comment, from every page, as the synchronous read does', () =>
    Effect.gen(function* () {
      const pages = [
        page([conversationComment('comment-1', account('sQVe'))], 'next'),
        page([conversationComment('comment-2', null)]),
      ];

      const both = yield* readBothWays(
        readConversationComments(target),
        (runGh) => readConversationCommentsSync(target, runGh),
        answerPages('comments', pages),
      );

      expect(both.effect).toEqual(both.sync);
    }),
  );

  it.effect('fail on a page that goes on but names no end cursor', () =>
    Effect.gen(function* () {
      const list = { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] };
      const reading = readReviews(target).pipe(withGh(() => makeListResponse('reviews', list)));
      const failure = yield* failureFields(reading);
      const message = 'gh returned a page that goes on but names no end cursor';

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );
});
