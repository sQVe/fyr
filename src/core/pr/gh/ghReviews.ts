import { readLatestNodes, readNodes, readOptionalRecord, readString } from './ghResponse.ts';
import type { JsonRecord } from './ghResponse.ts';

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

interface ReviewAuthor {
  login: string;
  isBot: boolean;
}

interface Review {
  id: string;
  state: string;
  body: string;
  author: ReviewAuthor | undefined;
  commit: string | undefined;
}

const readAuthor = (review: JsonRecord): ReviewAuthor | undefined => {
  const author = readOptionalRecord(review, 'author');

  if (author === undefined) {
    return undefined;
  }

  return { login: readString(author, 'login'), isBot: readString(author, '__typename') === 'Bot' };
};

const readReview = (review: JsonRecord): Review => {
  const commit = readOptionalRecord(review, 'commit');

  return {
    id: readString(review, 'id'),
    state: readString(review, 'state'),
    body: readString(review, 'body'),
    author: readAuthor(review),
    commit: commit === undefined ? undefined : readString(commit, 'oid'),
  };
};

const readRequestedBots = (pullRequest: JsonRecord): string[] => {
  const logins: string[] = [];

  for (const request of readNodes(pullRequest, 'reviewRequests')) {
    const reviewer = readOptionalRecord(request, 'requestedReviewer');
    const isBot = reviewer !== undefined && readString(reviewer, '__typename') === 'Bot';

    if (isBot) {
      logins.push(readString(reviewer, 'login'));
    }
  }

  return logins;
};

const listThreadComments = (pullRequest: JsonRecord): JsonRecord[] =>
  readNodes(pullRequest, 'reviewThreads').flatMap((thread) => readLatestNodes(thread, 'comments'));

const isReply = (comment: JsonRecord): boolean =>
  readOptionalRecord(comment, 'replyTo') !== undefined;

const readReviewId = (comment: JsonRecord): string | undefined => {
  const review = readOptionalRecord(comment, 'pullRequestReview');

  return review === undefined ? undefined : readString(review, 'id');
};

// GitHub makes a review for each reply that is written on its own. Such a review holds replies and
// starts no thread.
const listReplyReviewIds = (pullRequest: JsonRecord): Set<string | undefined> => {
  const comments = listThreadComments(pullRequest);
  const starters = comments.filter((comment) => !isReply(comment));
  const starterReviewIds = new Set(starters.map(readReviewId));
  const reviewIds = comments.map(readReviewId);

  return new Set(reviewIds.filter((id) => !starterReviewIds.has(id)));
};

// Only its author sees a review that is not submitted yet. A review that only holds replies, and
// gives no verdict and no summary, is no review of its own: its replies stand for it.
const listSubmittedReviews = (pullRequest: JsonRecord): Review[] => {
  const replyReviewIds = listReplyReviewIds(pullRequest);
  const reviews = readNodes(pullRequest, 'reviews').map(readReview);

  const holdsOnlyReplies = (review: Review): boolean => {
    const hasNoSummary = review.body.trim() === '';
    const isComment = review.state === 'COMMENTED';

    return hasNoSummary && isComment && replyReviewIds.has(review.id);
  };

  return reviews.filter((review) => review.state !== 'PENDING' && !holdsOnlyReplies(review));
};

// A bot that is a requested reviewer has not reviewed the head yet, whatever it reviewed before.
export const readBotReviews = (pullRequest: JsonRecord, head: string): BotReview[] => {
  const reviewIdsByLogin = new Map<string, string[]>();
  const requestedBots = readRequestedBots(pullRequest);

  for (const { id, author, commit } of listSubmittedReviews(pullRequest)) {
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

export const readChangeRequesters = (pullRequest: JsonRecord): string[] => {
  const requesters: string[] = [];

  for (const review of readNodes(pullRequest, 'latestOpinionatedReviews')) {
    const author = readAuthor(review);
    const requestsChanges = readString(review, 'state') === 'CHANGES_REQUESTED';

    if (requestsChanges && author?.isBot !== true) {
      requesters.push(author?.login ?? 'ghost');
    }
  }

  return requesters;
};

// GitHub shows the writing of a deleted account under the name `ghost`.
const readLogin = (owner: JsonRecord): string => {
  const author = readOptionalRecord(owner, 'author');

  return author === undefined ? 'ghost' : readString(author, 'login');
};

const readComments = (pullRequest: JsonRecord): Activity[] =>
  readLatestNodes(pullRequest, 'comments').map((comment) => ({
    kind: 'comment',
    id: readString(comment, 'id'),
    login: readLogin(comment),
  }));

const readReviews = (pullRequest: JsonRecord): Activity[] =>
  listSubmittedReviews(pullRequest).map(({ id, author, state }) => ({
    kind: 'review',
    id,
    login: author?.login ?? 'ghost',
    state,
  }));

// The first comment of a thread belongs to a review, which is listed as such.
const readReplies = (pullRequest: JsonRecord): Activity[] =>
  listThreadComments(pullRequest)
    .filter(isReply)
    .map((comment) => ({
      kind: 'reply',
      id: readString(comment, 'id'),
      login: readLogin(comment),
    }));

export const readActivityByOthers = (pullRequest: JsonRecord, viewer: JsonRecord): Activity[] => {
  const ownLogins = new Set([readLogin(pullRequest), readString(viewer, 'login')]);

  const activity = [
    ...readComments(pullRequest),
    ...readReviews(pullRequest),
    ...readReplies(pullRequest),
  ];

  return activity.filter((entry) => !ownLogins.has(entry.login));
};
