import { decodeVersionedJson } from '../../publish/publish.ts';
import { documentVersion, feedbackDocumentSchema } from './document.ts';
import type { FeedbackDocument } from './document.ts';

export interface BaselineComment {
  id: string;
  body: string;
  lastEditedAt: string | null;
}

export interface BaselineThread {
  id: string;
  path: string;
  line: number | null;
  isResolved: boolean;
  comments: BaselineComment[];
}

// A failing job of a GitHub Actions run, which is the only check that a plan can rerun.
export interface BaselineCheck {
  name: string;
  runId: number;
  jobId: number;
  attempt: number;
  headSha: string;
}

// What a read document says about the targets of a publish. Publish compares the live pull request
// with it, so it holds only what a write changes or depends on.
export interface Baseline {
  pullRequest: {
    number: number;
    id: string;
    url: string;
    baseRefName: string;
    headRefName: string;
    headRefOid: string;
    headRepositoryUrl: string | null;
    body: string;
  };
  threads: BaselineThread[];
  comments: BaselineComment[];
  reviews: BaselineComment[];
  checks: BaselineCheck[];
}

const decodeDocument = decodeVersionedJson({
  schema: feedbackDocumentSchema,
  version: documentVersion,
  root: 'document',
  fix: 'run fyr pr feedback <pr> --json again, and write the plan from the new document',
});

const toBaselineComment = ({
  id,
  body,
  lastEditedAt,
}: {
  readonly id: string;
  readonly body: string;
  readonly lastEditedAt: string | null;
}): BaselineComment => ({ id, body, lastEditedAt });

const toBaseline = (document: FeedbackDocument): Baseline => ({
  pullRequest: {
    number: document.pullRequest.number,
    id: document.pullRequest.id,
    url: document.pullRequest.url,
    baseRefName: document.pullRequest.baseRefName,
    headRefName: document.pullRequest.headRefName,
    headRefOid: document.pullRequest.headRefOid,
    headRepositoryUrl: document.pullRequest.headRepositoryUrl,
    body: document.pullRequest.body,
  },
  threads: document.threads.map((thread) => ({
    id: thread.id,
    path: thread.path,
    line: thread.line,
    isResolved: thread.isResolved,
    comments: thread.comments.map(toBaselineComment),
  })),
  comments: document.comments.map(toBaselineComment),
  reviews: document.reviews.map(toBaselineComment),
  // A check outside GitHub Actions has no job to rerun, so the baseline leaves it out.
  checks: document.failingChecks.flatMap((check) =>
    check.kind === 'other'
      ? []
      : [
          {
            name: check.name,
            runId: check.runId,
            jobId: check.jobId,
            attempt: check.attempt,
            headSha: check.headSha,
          },
        ],
  ),
});

export const parseBaseline = (value: unknown): Baseline => toBaseline(decodeDocument(value));
