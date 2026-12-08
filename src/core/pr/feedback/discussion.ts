import { readConversationCommentsSync, readReviewsSync, readReviewThreadsSync } from '../gh/gh.ts';
import type {
  ConversationComment,
  PullRequestTarget,
  ReviewSummary,
  ReviewThread,
  RunGh,
} from '../gh/gh.ts';
import type { AuthorKind, FindAuthorKind } from './authors.ts';

interface FeedbackThreadComment {
  id: string;
  author: string | null;
  authorKind: AuthorKind;
  body: string;
  createdAt: string;
  lastEditedAt: string | null;
}

export interface FeedbackThread {
  id: string;
  path: string;
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  // The login behind the last comment, which says whose turn it is in the thread.
  lastCommentAuthor: string | null;
  comments: FeedbackThreadComment[];
}

export interface FeedbackReview {
  id: string;
  author: string | null;
  authorKind: AuthorKind;
  state: string;
  body: string;
  lastEditedAt: string | null;
}

export interface FeedbackComment {
  id: string;
  author: string | null;
  body: string;
  lastEditedAt: string | null;
}

const describeThread = (thread: ReviewThread, findKind: FindAuthorKind): FeedbackThread => {
  const comments = thread.comments.map((comment) => ({
    id: comment.id,
    author: comment.author?.login ?? null,
    authorKind: findKind(comment.author),
    body: comment.body,
    createdAt: comment.createdAt,
    lastEditedAt: comment.lastEditedAt ?? null,
  }));

  return {
    id: thread.id,
    path: thread.path,
    line: thread.line ?? null,
    isResolved: thread.isResolved,
    isOutdated: thread.isOutdated,
    lastCommentAuthor: comments.at(-1)?.author ?? null,
    comments,
  };
};

// Only its author sees a review that is not submitted yet. GitHub makes a review with an empty body
// for comments in threads, and such a review says nothing beside its threads.
const hasSummary = (review: ReviewSummary): boolean => {
  const isSubmitted = review.state !== 'PENDING';
  const hasBody = review.body.trim() !== '';

  return isSubmitted && hasBody;
};

const describeReview = (review: ReviewSummary, findKind: FindAuthorKind): FeedbackReview => ({
  id: review.id,
  author: review.author?.login ?? null,
  authorKind: findKind(review.author),
  state: review.state,
  body: review.body,
  lastEditedAt: review.lastEditedAt ?? null,
});

const describeComment = (comment: ConversationComment): FeedbackComment => ({
  id: comment.id,
  author: comment.author ?? null,
  body: comment.body,
  lastEditedAt: comment.lastEditedAt ?? null,
});

export const readFeedbackThreads = (
  target: PullRequestTarget,
  findKind: FindAuthorKind,
  runGh: RunGh,
): FeedbackThread[] =>
  readReviewThreadsSync(target, runGh).map((thread) => describeThread(thread, findKind));

export const readFeedbackReviews = (
  target: PullRequestTarget,
  findKind: FindAuthorKind,
  runGh: RunGh,
): FeedbackReview[] =>
  readReviewsSync(target, runGh)
    .filter(hasSummary)
    .map((review) => describeReview(review, findKind));

export const readFeedbackComments = (target: PullRequestTarget, runGh: RunGh): FeedbackComment[] =>
  readConversationCommentsSync(target, runGh).map(describeComment);
