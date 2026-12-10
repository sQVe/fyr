import { Schema } from 'effect';

import { authorAnswer, toAuthor } from './author.ts';
import type { Author } from './author.ts';

type BotReviewState = 'this-head' | 'earlier-head' | 'pending';

export interface BotReview {
  login: string;
  state: BotReviewState;
  // The reviews of the head that the bot submitted, which stay while the bot is asked again.
  reviewIdsOnHead: string[];
}

export type Activity =
  | { kind: 'comment' | 'reply'; id: string; login: string }
  | { kind: 'review'; id: string; login: string; state: string };

interface Review {
  id: string;
  state: string;
  body: string;
  author: Author | undefined;
  commit: string | undefined;
}

// The review lists of a pull request, each one read in full.
export interface ReviewLists {
  comments: readonly CommentAnswer[];
  threads: readonly ThreadAnswer[];
  reviews: readonly ReviewAnswer[];
  reviewRequests: readonly ReviewRequestAnswer[];
}

const loginAnswer = Schema.NullOr(Schema.Struct({ login: Schema.String }));

export const commentAnswer = Schema.Struct({ id: Schema.String, author: loginAnswer });

const threadCommentAnswer = Schema.Struct({
  id: Schema.String,
  author: loginAnswer,
  replyTo: Schema.NullOr(Schema.Struct({ id: Schema.String })),
  pullRequestReview: Schema.NullOr(Schema.Struct({ id: Schema.String })),
});

export const threadAnswer = Schema.Struct({
  isResolved: Schema.Boolean,
  comments: Schema.Struct({ nodes: Schema.Array(threadCommentAnswer) }),
});

export const reviewAnswer = Schema.Struct({
  id: Schema.String,
  state: Schema.String,
  body: Schema.String,
  author: authorAnswer,
  commit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
});

const requestedBotAnswer = Schema.Struct({
  __typename: Schema.Literal('Bot'),
  login: Schema.String,
});

const requestedOtherAnswer = Schema.Struct({
  __typename: Schema.String.check(Schema.makeFilter((kind) => kind !== 'Bot')),
});

const requestedReviewerAnswer = Schema.Union([requestedBotAnswer, requestedOtherAnswer]);

export const reviewRequestAnswer = Schema.Struct({
  requestedReviewer: Schema.NullOr(requestedReviewerAnswer.annotate({ expected: 'object' })),
});

export const opinionatedReviewAnswer = Schema.Struct({
  state: Schema.String,
  author: authorAnswer,
});

type CommentAnswer = typeof commentAnswer.Type;

type ThreadAnswer = typeof threadAnswer.Type;

type ThreadCommentAnswer = typeof threadCommentAnswer.Type;

type ReviewAnswer = typeof reviewAnswer.Type;

type ReviewRequestAnswer = typeof reviewRequestAnswer.Type;

type OpinionatedReviewAnswer = typeof opinionatedReviewAnswer.Type;

const toReview = (review: ReviewAnswer): Review => ({
  id: review.id,
  state: review.state,
  body: review.body,
  author: toAuthor(review.author),
  commit: review.commit?.oid,
});

const readRequestedBots = (requests: readonly ReviewRequestAnswer[]): string[] =>
  requests.flatMap(({ requestedReviewer }) =>
    requestedReviewer !== null && 'login' in requestedReviewer ? [requestedReviewer.login] : [],
  );

const listThreadComments = (threads: readonly ThreadAnswer[]): ThreadCommentAnswer[] =>
  threads.flatMap((thread) => thread.comments.nodes);

const isReply = (comment: ThreadCommentAnswer): boolean => comment.replyTo !== null;

const readReviewId = (comment: ThreadCommentAnswer): string | undefined =>
  comment.pullRequestReview?.id;

// GitHub makes a review for each reply that is written on its own. Such a review holds replies and
// starts no thread.
const listReplyReviewIds = (threads: readonly ThreadAnswer[]): Set<string | undefined> => {
  const comments = listThreadComments(threads);
  const starters = comments.filter((comment) => !isReply(comment));
  const starterReviewIds = new Set(starters.map(readReviewId));
  const reviewIds = comments.map(readReviewId);

  return new Set(reviewIds.filter((id) => !starterReviewIds.has(id)));
};

// Only its author sees a review that is not submitted yet. A review that only holds replies, and
// gives no verdict and no summary, is no review of its own: its replies stand for it.
const listSubmittedReviews = (lists: ReviewLists): Review[] => {
  const replyReviewIds = listReplyReviewIds(lists.threads);
  const reviews = lists.reviews.map(toReview);

  const holdsOnlyReplies = (review: Review): boolean => {
    const hasNoSummary = review.body.trim() === '';
    const isComment = review.state === 'COMMENTED';

    return hasNoSummary && isComment && replyReviewIds.has(review.id);
  };

  return reviews.filter((review) => review.state !== 'PENDING' && !holdsOnlyReplies(review));
};

// A bot that is a requested reviewer has not reviewed the head yet, whatever it reviewed before.
export const readBotReviews = (lists: ReviewLists, head: string): BotReview[] => {
  const reviewIdsByLogin = new Map<string, string[]>();
  const requestedBots = readRequestedBots(lists.reviewRequests);

  for (const { id, author, commit } of listSubmittedReviews(lists)) {
    if (author?.isBot === true) {
      const earlierIds = reviewIdsByLogin.get(author.login) ?? [];
      const newIds = commit === head ? [id] : [];

      reviewIdsByLogin.set(author.login, [...earlierIds, ...newIds]);
    }
  }

  for (const login of requestedBots) {
    reviewIdsByLogin.set(login, reviewIdsByLogin.get(login) ?? []);
  }

  return [...reviewIdsByLogin].map(([login, reviewIdsOnHead]) => {
    const reviewedState = reviewIdsOnHead.length > 0 ? 'this-head' : 'earlier-head';
    const state = requestedBots.includes(login) ? 'pending' : reviewedState;

    return { login, state, reviewIdsOnHead };
  });
};

// GitHub shows the writing of a deleted account under the name `ghost`.
export const readLogin = (author: { readonly login: string } | null | undefined): string =>
  author?.login ?? 'ghost';

export const readChangeRequesters = (reviews: readonly OpinionatedReviewAnswer[]): string[] => {
  const requesters: string[] = [];

  for (const review of reviews) {
    const author = toAuthor(review.author);
    const requestsChanges = review.state === 'CHANGES_REQUESTED';

    if (requestsChanges && author?.isBot !== true) {
      requesters.push(readLogin(author));
    }
  }

  return requesters;
};

const readComments = (comments: readonly CommentAnswer[]): Activity[] =>
  comments.map((comment) => ({
    kind: 'comment',
    id: comment.id,
    login: readLogin(comment.author),
  }));

const readReviews = (lists: ReviewLists): Activity[] =>
  listSubmittedReviews(lists).map(({ id, author, state }) => ({
    kind: 'review',
    id,
    login: readLogin(author),
    state,
  }));

// The first comment of a thread belongs to a review, which is listed as such.
const readReplies = (threads: readonly ThreadAnswer[]): Activity[] =>
  listThreadComments(threads)
    .filter(isReply)
    .map((comment) => ({ kind: 'reply', id: comment.id, login: readLogin(comment.author) }));

export const readActivityByOthers = (
  lists: ReviewLists,
  ownLogins: { author: typeof loginAnswer.Type; viewer: string },
): Activity[] => {
  const own = new Set([readLogin(ownLogins.author), ownLogins.viewer]);

  const activity = [
    ...readComments(lists.comments),
    ...readReviews(lists),
    ...readReplies(lists.threads),
  ];

  return activity.filter((entry) => !own.has(entry.login));
};
