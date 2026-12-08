import { Effect, Result, Schema } from 'effect';

import { authorAnswer, toAuthor } from './author.ts';
import type { Author } from './author.ts';
import { askForPullRequestPage, pageAnswer, readAllPages, readAllPagesSync } from './pages.ts';
import type { PullRequestTarget } from './pages.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import { decodeGhResponse } from './response.ts';
import type { GhResponseError } from './response.ts';

export interface ReviewSummary {
  id: string;
  author: Author | undefined;
  state: string;
  body: string;
  lastEditedAt: string | undefined;
}

export interface ConversationComment {
  id: string;
  author: string | undefined;
  body: string;
  lastEditedAt: string | undefined;
}

type Read<Value> = Effect.Effect<Value, GhCommandError | GhResponseError, Gh>;

const reviewsQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id author { __typename login } state body lastEditedAt }
      }
    }
  }
}`;

const reviewAnswer = Schema.Struct({
  id: Schema.String,
  author: authorAnswer,
  state: Schema.String,
  body: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
});

const decodeReviewsPage = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        pullRequest: Schema.Struct({ reviews: pageAnswer(reviewAnswer) }),
      }),
    }),
  }),
);

const parseReviewsPage = (output: string) =>
  Result.map(decodeReviewsPage(output), (answer) => answer.data.repository.pullRequest.reviews);

const toReview = (review: typeof reviewAnswer.Type): ReviewSummary => ({
  id: review.id,
  author: toAuthor(review.author),
  state: review.state,
  body: review.body,
  lastEditedAt: review.lastEditedAt ?? undefined,
});

export const readReviews = (target: PullRequestTarget): Read<ReviewSummary[]> =>
  readAllPages(askForPullRequestPage(target, reviewsQuery), parseReviewsPage).pipe(
    Effect.map((reviews) => reviews.map(toReview)),
  );

export const readReviewsSync = (target: PullRequestTarget, runGh: RunGh): ReviewSummary[] =>
  readAllPagesSync(askForPullRequestPage(target, reviewsQuery), parseReviewsPage, runGh).map(
    toReview,
  );

const commentsQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id author { __typename login } body lastEditedAt }
      }
    }
  }
}`;

const commentAnswer = Schema.Struct({
  id: Schema.String,
  author: authorAnswer,
  body: Schema.String,
  lastEditedAt: Schema.NullOr(Schema.String),
});

const decodeCommentsPage = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        pullRequest: Schema.Struct({ comments: pageAnswer(commentAnswer) }),
      }),
    }),
  }),
);

const parseCommentsPage = (output: string) =>
  Result.map(decodeCommentsPage(output), (answer) => answer.data.repository.pullRequest.comments);

const toComment = (comment: typeof commentAnswer.Type): ConversationComment => ({
  id: comment.id,
  author: comment.author?.login,
  body: comment.body,
  lastEditedAt: comment.lastEditedAt ?? undefined,
});

export const readConversationComments = (target: PullRequestTarget): Read<ConversationComment[]> =>
  readAllPages(askForPullRequestPage(target, commentsQuery), parseCommentsPage).pipe(
    Effect.map((comments) => comments.map(toComment)),
  );

export const readConversationCommentsSync = (
  target: PullRequestTarget,
  runGh: RunGh,
): ConversationComment[] =>
  readAllPagesSync(askForPullRequestPage(target, commentsQuery), parseCommentsPage, runGh).map(
    toComment,
  );
