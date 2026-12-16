import { Schema } from 'effect';

import { feedbackCheckSchema } from './checks.ts';
import { feedbackCommentSchema, feedbackReviewSchema, feedbackThreadSchema } from './discussion.ts';

export const documentVersion = 3;

const feedbackPullRequestSchema = Schema.Struct({
  number: Schema.Int,
  id: Schema.String,
  url: Schema.String,
  state: Schema.Literals(['open', 'merged', 'closed']),
  isDraft: Schema.Boolean,
  author: Schema.NullOr(Schema.String),
  // The login of the signed-in account.
  viewer: Schema.String,
  baseRefName: Schema.String,
  // The commit that the base branch points at now.
  baseHead: Schema.NullOr(Schema.String),
  headRefName: Schema.String,
  headRefOid: Schema.String,
  headRepositoryUrl: Schema.NullOr(Schema.String),
  isCrossRepository: Schema.Boolean,
  mergeable: Schema.String,
  // `null` when the verdict read could not read the pull request.
  mergeState: Schema.NullOr(Schema.String),
  // `null` when the verdict read could not tell.
  rebase: Schema.NullOr(Schema.Literals(['conflict', 'behind', 'none'])),
  // The state of the checks that `fyr pr status` counts, and `null` when it could not be read.
  checks: Schema.NullOr(Schema.Literals(['none', 'failed', 'pending', 'skipped', 'passed'])),
  body: Schema.String,
});

// What `fyr pr feedback <pr> --json` prints. A value that GitHub does not have is `null`, so every
// key is always present.
export const feedbackDocumentSchema = Schema.Struct({
  version: Schema.Literal(documentVersion),
  pullRequest: feedbackPullRequestSchema,
  threads: Schema.Array(feedbackThreadSchema),
  reviews: Schema.Array(feedbackReviewSchema),
  comments: Schema.Array(feedbackCommentSchema),
  failingChecks: Schema.Array(feedbackCheckSchema),
  // The verdict of `fyr pr status`: ready when no blocker is left.
  ready: Schema.Boolean,
  blockers: Schema.Array(Schema.String),
});

export type FeedbackPullRequest = typeof feedbackPullRequestSchema.Type;

export type FeedbackDocument = typeof feedbackDocumentSchema.Type;
