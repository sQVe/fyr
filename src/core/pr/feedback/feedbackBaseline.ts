import { readBoolean, readList, readNumber, readRecord, readString } from './feedbackJson.ts';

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
    headRefName: string;
    headRefOid: string;
    headRepositoryUrl: string | null;
    body: string;
  };
  threads: BaselineThread[];
  // The IDs of the top-level comments, so a later one is known as new.
  commentIds: string[];
  checks: BaselineCheck[];
}

const readNullable = <Value>(
  value: unknown,
  name: string,
  read: (value: unknown, name: string) => Value,
): Value | null => (value === null ? null : read(value, name));

const parsePullRequest = (value: unknown): Baseline['pullRequest'] => {
  const name = 'document.pullRequest';
  const pullRequest = readRecord(value, name);

  return {
    number: readNumber(pullRequest.number, `${name}.number`),
    id: readString(pullRequest.id, `${name}.id`),
    url: readString(pullRequest.url, `${name}.url`),
    headRefName: readString(pullRequest.headRefName, `${name}.headRefName`),
    headRefOid: readString(pullRequest.headRefOid, `${name}.headRefOid`),
    headRepositoryUrl: readNullable(
      pullRequest.headRepositoryUrl,
      `${name}.headRepositoryUrl`,
      readString,
    ),
    body: readString(pullRequest.body, `${name}.body`),
  };
};

const parseComment = (value: unknown, name: string): BaselineComment => {
  const comment = readRecord(value, name);

  return {
    id: readString(comment.id, `${name}.id`),
    body: readString(comment.body, `${name}.body`),
    lastEditedAt: readNullable(comment.lastEditedAt, `${name}.lastEditedAt`, readString),
  };
};

const parseThread = (value: unknown, name: string): BaselineThread => {
  const thread = readRecord(value, name);

  return {
    id: readString(thread.id, `${name}.id`),
    path: readString(thread.path, `${name}.path`),
    line: readNullable(thread.line, `${name}.line`, readNumber),
    isResolved: readBoolean(thread.isResolved, `${name}.isResolved`),
    comments: readList(thread.comments, `${name}.comments`).map((comment, index) =>
      parseComment(comment, `${name}.comments[${index}]`),
    ),
  };
};

const parseCommentId = (value: unknown, name: string): string =>
  readString(readRecord(value, name).id, `${name}.id`);

// A check outside GitHub Actions has no job to rerun, so the baseline leaves it out.
const parseCheck = (value: unknown, name: string): BaselineCheck[] => {
  const check = readRecord(value, name);
  const kind = readString(check.kind, `${name}.kind`);

  if (kind === 'other') {
    return [];
  }

  if (kind !== 'actions') {
    throw new Error(`${name}.kind is not actions or other`);
  }

  return [
    {
      name: readString(check.name, `${name}.name`),
      runId: readNumber(check.runId, `${name}.runId`),
      jobId: readNumber(check.jobId, `${name}.jobId`),
      attempt: readNumber(check.attempt, `${name}.attempt`),
      headSha: readString(check.headSha, `${name}.headSha`),
    },
  ];
};

export const parseBaseline = (value: unknown): Baseline => {
  const document = readRecord(value, 'document');

  return {
    pullRequest: parsePullRequest(document.pullRequest),
    threads: readList(document.threads, 'document.threads').map((thread, index) =>
      parseThread(thread, `document.threads[${index}]`),
    ),
    commentIds: readList(document.comments, 'document.comments').map((comment, index) =>
      parseCommentId(comment, `document.comments[${index}]`),
    ),
    checks: readList(document.failingChecks, 'document.failingChecks').flatMap((check, index) =>
      parseCheck(check, `document.failingChecks[${index}]`),
    ),
  };
};
