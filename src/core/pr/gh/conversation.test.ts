import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  account,
  bot,
  conversationComment,
  makeListResponse,
  page,
  reviewSummary,
} from '../../../../tests/feedbackResponse.ts';
import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { readConversationComments, readReviews } from './conversation.ts';
import { GhResponseError } from './response.ts';

const target = { repository, number: 30 };

describe('readReviews', () => {
  it.effect('reads every review, from every page', () =>
    Effect.gen(function* () {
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

      const reviews = yield* readReviews(target).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeListResponse('reviews', pages[calls.length - 1] ?? page([]));
        }),
      );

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
    }),
  );

  it.effect('fails on a page that goes on but names no end cursor', () =>
    Effect.gen(function* () {
      const list = { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] };
      const reading = readReviews(target).pipe(withGh(() => makeListResponse('reviews', list)));
      const failure = yield* failureOf(reading);
      const message = 'gh returned a page that goes on but names no end cursor';

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('readConversationComments', () => {
  it.effect('reads each comment of the conversation, from every page', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const pages = [
        page([conversationComment('comment-1', account('sQVe'))], 'next'),
        page([{ ...conversationComment('comment-2', null), lastEditedAt: 'edit-time' }]),
      ];

      const comments = yield* readConversationComments(target).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return makeListResponse('comments', pages[calls.length - 1] ?? page([]));
        }),
      );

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
    }),
  );
});
