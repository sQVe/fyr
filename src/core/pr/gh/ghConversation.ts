import { readAuthor } from './ghAuthor.ts';
import type { Author } from './ghAuthor.ts';
import { readOptionalString, readRecord, readString } from './ghJson.ts';
import type { JsonRecord } from './ghJson.ts';
import { readPullRequestNodes } from './ghPages.ts';
import type { PullRequestTarget } from './ghPages.ts';
import type { RunGh } from './ghProcess.ts';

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
  lastEditedAt: string | undefined;
}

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

const readReview = (node: JsonRecord): ReviewSummary => ({
  id: readString(node, 'id'),
  author: readAuthor(node),
  state: readString(node, 'state'),
  body: readString(node, 'body'),
  lastEditedAt: readOptionalString(node, 'lastEditedAt'),
});

const pickReviews = (pullRequest: JsonRecord): JsonRecord => readRecord(pullRequest, 'reviews');

// GitHub makes a review with an empty body for comments in threads, and such a review says
// nothing beside its threads.
export const readReviewSummaries = (target: PullRequestTarget, runGh: RunGh): ReviewSummary[] =>
  readPullRequestNodes(target, reviewsQuery, pickReviews, runGh)
    .map(readReview)
    .filter((review) => review.body !== '');

const commentsQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id author { __typename login } lastEditedAt }
      }
    }
  }
}`;

const readComment = (node: JsonRecord): ConversationComment => ({
  id: readString(node, 'id'),
  author: readAuthor(node)?.login,
  lastEditedAt: readOptionalString(node, 'lastEditedAt'),
});

const pickComments = (pullRequest: JsonRecord): JsonRecord => readRecord(pullRequest, 'comments');

export const readConversationComments = (
  target: PullRequestTarget,
  runGh: RunGh,
): ConversationComment[] =>
  readPullRequestNodes(target, commentsQuery, pickComments, runGh).map(readComment);
