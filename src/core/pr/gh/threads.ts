import { Effect, Result, Schema } from 'effect';

import { authorAnswer, toAuthor } from './author.ts';
import type { Author } from './author.ts';
import {
  askForPage,
  askForPullRequestPage,
  pageAnswer,
  readAllPages,
  readAllPagesSync,
  readLaterPages,
  readLaterPagesSync,
} from './pages.ts';
import type { PullRequestTarget } from './pages.ts';
import { hasGhExitStatus } from './process.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import { decodeGhResponse } from './response.ts';
import type { GhResponseError } from './response.ts';

interface ThreadComment {
  id: string;
  author: Author | undefined;
  body: string;
  createdAt: string;
  lastEditedAt: string | undefined;
}

export interface ReviewThread {
  id: string;
  path: string;
  line: number | undefined;
  isResolved: boolean;
  isOutdated: boolean;
  comments: ThreadComment[];
}

type Read<Value> = Effect.Effect<Value, GhCommandError | GhResponseError, Gh>;

const commentsPage = `pageInfo { hasNextPage endCursor }
            nodes { id author { __typename login } body createdAt lastEditedAt }`;

const threadsQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          comments(first: 100) {
            ${commentsPage}
          }
        }
      }
    }
  }
}`;

const threadCommentsQuery = `query($id: ID!, $cursor: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $cursor) {
        ${commentsPage}
      }
    }
  }
}`;

const commentAnswer = Schema.Struct({
  id: Schema.String,
  author: authorAnswer,
  body: Schema.String,
  createdAt: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
});

const threadAnswer = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  path: Schema.String,
  line: Schema.NullOr(Schema.Finite),
  comments: pageAnswer(commentAnswer),
});

type ThreadAnswer = typeof threadAnswer.Type;

type CommentAnswer = typeof commentAnswer.Type;

const decodeThreadsPage = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        pullRequest: Schema.Struct({ reviewThreads: pageAnswer(threadAnswer) }),
      }),
    }),
  }),
);

const decodeCommentsPage = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({ node: Schema.Struct({ comments: pageAnswer(commentAnswer) }) }),
  }),
);

const parseThreadsPage = (output: string) =>
  Result.map(
    decodeThreadsPage(output),
    (answer) => answer.data.repository.pullRequest.reviewThreads,
  );

const parseCommentsPage = (output: string) =>
  Result.map(decodeCommentsPage(output), (answer) => answer.data.node.comments);

// The comments after the first 100 of a thread are read by the node ID of the thread, one page a
// call.
const askForCommentsPage = (id: string) => askForPage(threadCommentsQuery, ['-f', `id=${id}`]);

// A thread deleted after the list of threads was read no longer resolves by its node ID.
const isDeleted = (error: unknown, id: string): error is GhCommandError =>
  hasGhExitStatus(error) &&
  error.message.includes(`Could not resolve to a node with the global id of '${id}'`);

const toThread = (thread: ThreadAnswer, comments: CommentAnswer[]): ReviewThread => ({
  id: thread.id,
  path: thread.path,
  line: thread.line ?? undefined,
  isResolved: thread.isResolved,
  isOutdated: thread.isOutdated,
  comments: comments.map((comment) => ({
    id: comment.id,
    author: toAuthor(comment.author),
    body: comment.body,
    createdAt: comment.createdAt,
    lastEditedAt: comment.lastEditedAt ?? undefined,
  })),
});

const readThread = (thread: ThreadAnswer): Read<ReviewThread | undefined> =>
  readLaterPages(thread.comments, askForCommentsPage(thread.id), parseCommentsPage).pipe(
    Effect.map((comments) => toThread(thread, comments)),
    Effect.catchIf(
      (error) => isDeleted(error, thread.id),
      () => Effect.undefined,
    ),
  );

const readThreadSync = (thread: ThreadAnswer, runGh: RunGh): ReviewThread | undefined => {
  const askPage = askForCommentsPage(thread.id);

  try {
    return toThread(thread, readLaterPagesSync(thread.comments, askPage, parseCommentsPage, runGh));
  } catch (error) {
    if (isDeleted(error, thread.id)) {
      return undefined;
    }

    throw error;
  }
};

const isThread = (thread: ReviewThread | undefined): thread is ReviewThread => thread !== undefined;

export const readReviewThreads = (target: PullRequestTarget): Read<ReviewThread[]> =>
  readAllPages(askForPullRequestPage(target, threadsQuery), parseThreadsPage).pipe(
    Effect.flatMap((threads) => Effect.forEach(threads, readThread)),
    Effect.map((threads) => threads.filter(isThread)),
  );

export const readReviewThreadsSync = (target: PullRequestTarget, runGh: RunGh): ReviewThread[] =>
  readAllPagesSync(askForPullRequestPage(target, threadsQuery), parseThreadsPage, runGh)
    .map((thread) => readThreadSync(thread, runGh))
    .filter(isThread);
