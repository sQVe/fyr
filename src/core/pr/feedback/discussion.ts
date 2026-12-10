import { Effect, Schema } from 'effect';

import { readConversationComments, readReviews, readReviewThreads } from '../gh/gh.ts';
import type {
  ConversationComment,
  GhRead,
  PullRequestTarget,
  ReviewSummary,
  ReviewThread,
} from '../gh/gh.ts';
import { authorKindSchema } from './authors.ts';
import type { FindAuthorKind } from './authors.ts';

const feedbackThreadCommentSchema = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Schema.String),
  authorKind: authorKindSchema,
  body: Schema.String,
  createdAt: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
});

export const feedbackThreadSchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Int),
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  // The login behind the last comment, which says whose turn it is in the thread.
  lastCommentAuthor: Schema.NullOr(Schema.String),
  comments: Schema.Array(feedbackThreadCommentSchema),
});

export const feedbackReviewSchema = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Schema.String),
  authorKind: authorKindSchema,
  state: Schema.String,
  body: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
});

export const feedbackCommentSchema = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Schema.String),
  body: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
});

export type FeedbackThread = typeof feedbackThreadSchema.Type;

export type FeedbackReview = typeof feedbackReviewSchema.Type;

export type FeedbackComment = typeof feedbackCommentSchema.Type;

const describeThread = (thread: ReviewThread, findKind: FindAuthorKind): GhRead<FeedbackThread> =>
  Effect.forEach(thread.comments, (comment) =>
    findKind(comment.author).pipe(
      Effect.map((authorKind) => ({
        id: comment.id,
        author: comment.author?.login ?? null,
        authorKind,
        body: comment.body,
        createdAt: comment.createdAt,
        lastEditedAt: comment.lastEditedAt ?? null,
      })),
    ),
  ).pipe(
    Effect.map((comments) => ({
      id: thread.id,
      path: thread.path,
      line: thread.line ?? null,
      isResolved: thread.isResolved,
      isOutdated: thread.isOutdated,
      lastCommentAuthor: comments.at(-1)?.author ?? null,
      comments,
    })),
  );

// Only its author sees a review that is not submitted yet. GitHub makes a review with an empty body
// for comments in threads, and such a review says nothing beside its threads.
const hasSummary = (review: ReviewSummary): boolean => {
  const isSubmitted = review.state !== 'PENDING';
  const hasBody = review.body.trim() !== '';

  return isSubmitted && hasBody;
};

const describeReview = (review: ReviewSummary, findKind: FindAuthorKind): GhRead<FeedbackReview> =>
  findKind(review.author).pipe(
    Effect.map((authorKind) => ({
      id: review.id,
      author: review.author?.login ?? null,
      authorKind,
      state: review.state,
      body: review.body,
      lastEditedAt: review.lastEditedAt ?? null,
    })),
  );

const describeComment = (comment: ConversationComment): FeedbackComment => ({
  id: comment.id,
  author: comment.author ?? null,
  body: comment.body,
  lastEditedAt: comment.lastEditedAt ?? null,
});

export const readFeedbackThreads = (
  target: PullRequestTarget,
  findKind: FindAuthorKind,
): GhRead<FeedbackThread[]> =>
  readReviewThreads(target).pipe(
    Effect.flatMap((threads) =>
      Effect.forEach(threads, (thread) => describeThread(thread, findKind)),
    ),
  );

export const readFeedbackReviews = (
  target: PullRequestTarget,
  findKind: FindAuthorKind,
): GhRead<FeedbackReview[]> =>
  readReviews(target).pipe(
    Effect.flatMap((reviews) =>
      Effect.forEach(reviews.filter(hasSummary), (review) => describeReview(review, findKind)),
    ),
  );

export const readFeedbackComments = (target: PullRequestTarget): GhRead<FeedbackComment[]> =>
  readConversationComments(target).pipe(Effect.map((comments) => comments.map(describeComment)));
