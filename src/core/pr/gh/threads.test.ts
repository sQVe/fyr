import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { errorFields } from '../../../../tests/errorFields.ts';
import {
  account,
  bot,
  makeThreadCommentsResponse,
  makeThreadsResponse,
  page,
  reviewComment,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import { failureFields } from '../../../../tests/ghFailure.ts';
import { readBothWays, withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { GhCommandError } from './process.ts';
import type { RunGh } from './process.ts';
import { GhResponseError } from './response.ts';
import { readReviewThreads, readReviewThreadsSync } from './threads.ts';

const target = { repository, number: 30 };

describe('readReviewThreadsSync', () => {
  test('reads each thread, resolved or not, with its comments', () => {
    const edited = { ...reviewComment('comment-2', account('sQVe')), lastEditedAt: 'edit-time' };

    const threads = readReviewThreadsSync(target, () =>
      makeThreadsResponse(
        page([
          reviewThread('thread-1', page([reviewComment('comment-1', bot('copilot')), edited])),
          reviewThread('thread-2', page([reviewComment('comment-3', account('octocat'))]), {
            isResolved: true,
          }),
          reviewThread('thread-3', page([reviewComment('comment-4', null)]), {
            isOutdated: true,
            path: 'src/main.ts',
            line: null,
          }),
        ]),
      ),
    );

    expect(threads).toEqual([
      {
        id: 'thread-1',
        path: 'src/cli.ts',
        line: 12,
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: 'comment-1',
            author: { login: 'copilot', isBot: true },
            body: 'Body of comment-1',
            createdAt: '2026-12-06T07:53:15Z',
            lastEditedAt: undefined,
          },
          {
            id: 'comment-2',
            author: { login: 'sQVe', isBot: false },
            body: 'Body of comment-2',
            createdAt: '2026-12-06T07:53:15Z',
            lastEditedAt: 'edit-time',
          },
        ],
      },
      {
        id: 'thread-2',
        path: 'src/cli.ts',
        line: 12,
        isResolved: true,
        isOutdated: false,
        comments: [
          {
            id: 'comment-3',
            author: { login: 'octocat', isBot: false },
            body: 'Body of comment-3',
            createdAt: '2026-12-06T07:53:15Z',
            lastEditedAt: undefined,
          },
        ],
      },
      {
        id: 'thread-3',
        path: 'src/main.ts',
        line: undefined,
        isResolved: false,
        isOutdated: true,
        comments: [
          {
            id: 'comment-4',
            author: undefined,
            body: 'Body of comment-4',
            createdAt: '2026-12-06T07:53:15Z',
            lastEditedAt: undefined,
          },
        ],
      },
    ]);
  });

  test('reads the threads of every page from the named repository', () => {
    const calls: string[][] = [];

    const pages = [
      page([reviewThread('thread-1', page([reviewComment('comment-1', account('sQVe'))]))], 'next'),
      page([reviewThread('thread-2', page([reviewComment('comment-2', account('sQVe'))]))]),
    ];

    const threads = readReviewThreadsSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return makeThreadsResponse(pages[calls.length - 1] ?? page([]));
    });

    const named = ['api', 'graphql', '-f', 'owner=sQVe', '-f', 'name=fyr', '-F', 'number=30'];

    expect({ calls, ids: threads.map((thread) => thread.id) }).toEqual({
      calls: [
        [...named, '-f', expect.stringContaining('reviewThreads(first: 100, after: $cursor)')],
        [...named, '-f', 'cursor=next', '-f', expect.stringContaining('reviewThreads(first: 100')],
      ],
      ids: ['thread-1', 'thread-2'],
    });
  });

  test('reads the later comments of a long thread by the node ID of the thread', () => {
    const calls: string[][] = [];

    const laterPages = [
      page([reviewComment('comment-2', account('sQVe'))], 'third'),
      page([reviewComment('comment-3', account('sQVe'))]),
    ];

    const threads = readReviewThreadsSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return calls.length === 1
        ? makeThreadsResponse(
            page([
              reviewThread(
                'thread-1',
                page([reviewComment('comment-1', account('sQVe'))], 'second'),
              ),
            ]),
          )
        : makeThreadCommentsResponse(laterPages[calls.length - 2] ?? page([]));
    });

    const byNode = ['api', 'graphql', '-f', 'id=thread-1'];

    expect({
      laterCalls: calls.slice(1),
      ids: threads.map((thread) => thread.comments.map((comment) => comment.id)),
    }).toEqual({
      laterCalls: [
        [...byNode, '-f', 'cursor=second', '-f', expect.stringContaining('node(id: $id)')],
        [...byNode, '-f', 'cursor=third', '-f', expect.stringContaining('node(id: $id)')],
      ],
      ids: [['comment-1', 'comment-2', 'comment-3']],
    });
  });

  test('leaves out a thread deleted before its later comments are read', () => {
    const threads = readReviewThreadsSync(target, (ghArguments) => {
      if (ghArguments.includes('id=thread-1')) {
        throw new GhCommandError({
          message: "gh: Could not resolve to a node with the global id of 'thread-1'",
          exitStatus: 1,
        });
      }

      return makeThreadsResponse(
        page([
          reviewThread('thread-1', page([reviewComment('comment-1', account('sQVe'))], 'second')),
          reviewThread('thread-2', page([reviewComment('comment-2', account('sQVe'))])),
        ]),
      );
    });

    expect(threads.map((thread) => thread.id)).toEqual(['thread-2']);
  });

  test('stops on any other failed read of later comments', () => {
    const threads = page([
      reviewThread('thread-1', page([reviewComment('comment-1', account('sQVe'))], 'second')),
    ]);

    const runGh: RunGh = (ghArguments) => {
      if (ghArguments.includes('id=thread-1')) {
        throw new GhCommandError({
          message: "gh: Could not resolve to a node with the global id of 'thread-9'",
          exitStatus: 1,
        });
      }

      return makeThreadsResponse(threads);
    };

    expect(() => readReviewThreadsSync(target, runGh)).toThrow(
      "gh: Could not resolve to a node with the global id of 'thread-9'",
    );
  });

  test('refuses an edit time that is neither text nor null', () => {
    const comment = { ...reviewComment('comment-1', account('sQVe')), lastEditedAt: 7 };
    const threads = page([reviewThread('thread-1', page([comment]))]);

    const message =
      'gh returned an unexpected response at ' +
      'data.repository.pullRequest.reviewThreads.nodes[0].comments.nodes[0].lastEditedAt: ' +
      'Expected string | null';

    expect(() => readReviewThreadsSync(target, () => makeThreadsResponse(threads))).toThrow(
      new GhResponseError({ message }),
    );
  });
});

const answerThreads = (): RunGh => {
  let calls = 0;

  return (ghArguments) => {
    calls += 1;

    if (ghArguments.includes('id=thread-3')) {
      throw new GhCommandError({
        message: "gh: Could not resolve to a node with the global id of 'thread-3'",
        exitStatus: 1,
      });
    }

    if (ghArguments.includes('id=thread-1')) {
      return makeThreadCommentsResponse(page([reviewComment(`comment-1-${calls}`, null)]));
    }

    const isFirst = !ghArguments.includes('cursor=next');

    const threads = isFirst
      ? page(
          [
            reviewThread('thread-1', page([reviewComment('comment-1', bot('copilot'))], 'more')),
            reviewThread('thread-2', page([reviewComment('comment-2', account('sQVe'))])),
          ],
          'next',
        )
      : page([reviewThread('thread-3', page([reviewComment('comment-3', null)], 'more'))]);

    return makeThreadsResponse(threads);
  };
};

describe('readReviewThreads', () => {
  it.effect('reads threads and their later comments as the synchronous read does', () =>
    Effect.gen(function* () {
      const both = yield* readBothWays(
        readReviewThreads(target),
        (runGh) => readReviewThreadsSync(target, runGh),
        answerThreads,
      );

      expect(both.effect).toEqual(both.sync);
    }),
  );

  it.effect('fails on any other failed read of later comments', () =>
    Effect.gen(function* () {
      const failed = new GhCommandError({ message: 'gh: Bad Gateway (HTTP 502)', exitStatus: 1 });

      const threads = page([
        reviewThread('thread-1', page([reviewComment('comment-1', account('sQVe'))], 'second')),
      ]);

      const reading = readReviewThreads(target).pipe(
        withGh((ghArguments) => {
          if (ghArguments.includes('id=thread-1')) {
            throw failed;
          }

          return makeThreadsResponse(threads);
        }),
      );

      const failure = yield* failureFields(reading);

      expect(failure).toEqual(errorFields(failed));
    }),
  );

  it.effect('fails on a thread without its path', () =>
    Effect.gen(function* () {
      const thread = { ...reviewThread('thread-1', page([])), path: null };

      const reading = readReviewThreads(target).pipe(
        withGh(() => makeThreadsResponse(page([thread]))),
      );

      const failure = yield* failureFields(reading);

      const message =
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].path: Expected string';

      expect(failure).toEqual(errorFields(new GhResponseError({ message })));
    }),
  );
});
