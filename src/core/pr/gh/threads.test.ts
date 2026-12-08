import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import {
  account,
  bot,
  makeThreadCommentsResponse,
  makeThreadsResponse,
  page,
  reviewComment,
  reviewThread,
} from '../../../../tests/feedbackResponse.ts';
import { failureOf } from '../../../../tests/ghFailure.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { GhCommandError } from './process.ts';
import type { RunGh } from './process.ts';
import { GhResponseError } from './response.ts';
import { readReviewThreads, readReviewThreadsSync } from './threads.ts';

const target = { repository, number: 30 };

const readThreads = (runGh: RunGh) => readReviewThreads(target).pipe(withGh(runGh));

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
  it.effect('reads each thread, resolved or not, with its comments', () =>
    Effect.gen(function* () {
      const edited = { ...reviewComment('comment-2', account('sQVe')), lastEditedAt: 'edit-time' };

      const threads = yield* readThreads(() =>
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
    }),
  );

  it.effect('reads the threads of every page from the named repository', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const pages = [
        page(
          [reviewThread('thread-1', page([reviewComment('comment-1', account('sQVe'))]))],
          'next',
        ),
        page([reviewThread('thread-2', page([reviewComment('comment-2', account('sQVe'))]))]),
      ];

      const threads = yield* readThreads((ghArguments) => {
        calls.push(ghArguments);

        return makeThreadsResponse(pages[calls.length - 1] ?? page([]));
      });

      const named = ['api', 'graphql', '-f', 'owner=sQVe', '-f', 'name=fyr', '-F', 'number=30'];

      expect({ calls, ids: threads.map((thread) => thread.id) }).toEqual({
        calls: [
          [...named, '-f', expect.stringContaining('reviewThreads(first: 100, after: $cursor)')],
          [
            ...named,
            '-f',
            'cursor=next',
            '-f',
            expect.stringContaining('reviewThreads(first: 100'),
          ],
        ],
        ids: ['thread-1', 'thread-2'],
      });
    }),
  );

  it.effect('reads the later comments of a long thread by the node ID of the thread', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const laterPages = [
        page([reviewComment('comment-2', account('sQVe'))], 'third'),
        page([reviewComment('comment-3', account('sQVe'))]),
      ];

      const threads = yield* readThreads((ghArguments) => {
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
    }),
  );

  it.effect('leaves out a thread deleted before its later comments are read', () =>
    Effect.gen(function* () {
      const threads = yield* readThreads((ghArguments) => {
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
    }),
  );

  it.effect('fails when a signal ends gh after it says the thread is gone', () =>
    Effect.gen(function* () {
      const threads = page([
        reviewThread('thread-1', page([reviewComment('comment-1', account('sQVe'))], 'second')),
      ]);

      const gone = new GhCommandError({
        message: "gh: Could not resolve to a node with the global id of 'thread-1'",
        exitStatus: null,
      });

      const runGh: RunGh = (ghArguments) => {
        if (ghArguments.includes('id=thread-1')) {
          throw gone;
        }

        return makeThreadsResponse(threads);
      };

      const failure = yield* failureOf(readThreads(runGh));

      expect(failure).toEqual(gone);
    }),
  );

  it.effect('fails when gh cannot resolve a node other than the thread it reads', () =>
    Effect.gen(function* () {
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

      const failure = yield* failureOf(readThreads(runGh));

      expect(failure).toEqual(
        new GhCommandError({
          message: "gh: Could not resolve to a node with the global id of 'thread-9'",
          exitStatus: 1,
        }),
      );
    }),
  );

  it.effect('fails on an edit time that is neither text nor null', () =>
    Effect.gen(function* () {
      const comment = { ...reviewComment('comment-1', account('sQVe')), lastEditedAt: 7 };
      const threads = page([reviewThread('thread-1', page([comment]))]);

      const message =
        'gh returned an unexpected response at ' +
        'data.repository.pullRequest.reviewThreads.nodes[0].comments.nodes[0].lastEditedAt: ' +
        'Expected string | null';

      const failure = yield* failureOf(readThreads(() => makeThreadsResponse(threads)));

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );

  it.effect(
    'reads the later comments of each thread and leaves out a deleted one from a later page',
    () =>
      Effect.gen(function* () {
        const threads = yield* readThreads(answerThreads());

        expect(
          threads.map((thread) => [thread.id, thread.comments.map((comment) => comment.id)]),
        ).toEqual([
          ['thread-1', ['comment-1', 'comment-1-3']],
          ['thread-2', ['comment-2']],
        ]);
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

      const failure = yield* failureOf(reading);

      expect(failure).toEqual(failed);
    }),
  );

  it.effect('fails on a thread without its path', () =>
    Effect.gen(function* () {
      const thread = { ...reviewThread('thread-1', page([])), path: null };

      const reading = readReviewThreads(target).pipe(
        withGh(() => makeThreadsResponse(page([thread]))),
      );

      const failure = yield* failureOf(reading);

      const message =
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].path: Expected string';

      expect(failure).toEqual(new GhResponseError({ message }));
    }),
  );
});

describe('readReviewThreadsSync', () => {
  test('reads the threads through runGh', () => {
    const calls: string[][] = [];

    const threads = readReviewThreadsSync(target, (ghArguments) => {
      calls.push(ghArguments);

      return makeThreadsResponse(page([reviewThread('thread-1', page([]))]));
    });

    expect({ calls: calls.length, ids: threads.map((thread) => thread.id) }).toEqual({
      calls: 1,
      ids: ['thread-1'],
    });
  });
});
