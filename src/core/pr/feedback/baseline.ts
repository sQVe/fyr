import type { FeedbackDocument } from './feedback.ts';
import {
  readBoolean,
  readList,
  readNumber,
  readRecord,
  readString,
  rejectOtherVersion,
  rejectUnknownKeys,
} from './json.ts';
import type { JsonRecord } from './json.ts';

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
  comments: BaselineComment[];
  reviews: BaselineComment[];
  checks: BaselineCheck[];
}

type DocumentThread = FeedbackDocument['threads'][number];

type DocumentCheck = FeedbackDocument['failingChecks'][number];

type ActionsCheck = Extract<DocumentCheck, { kind: 'actions' }>;

type DocumentLog = ActionsCheck['log'];

type BaseRun = ActionsCheck['base'];

export const documentVersion = 1;

// Takes every key of `Value`, so the compiler names a key that the writer adds and the reader lacks.
const listKeys = <Value>(keys: Record<keyof Value, true>): string[] => Object.keys(keys);

const documentKeys = listKeys<FeedbackDocument>({
  version: true,
  pullRequest: true,
  threads: true,
  reviews: true,
  comments: true,
  failingChecks: true,
  ready: true,
  blockers: true,
});

const pullRequestKeys = listKeys<FeedbackDocument['pullRequest']>({
  number: true,
  id: true,
  url: true,
  state: true,
  isDraft: true,
  author: true,
  viewer: true,
  baseRefName: true,
  baseHead: true,
  headRefName: true,
  headRefOid: true,
  headRepositoryUrl: true,
  isCrossRepository: true,
  mergeable: true,
  mergeState: true,
  body: true,
});

const threadKeys = listKeys<DocumentThread>({
  id: true,
  path: true,
  line: true,
  isResolved: true,
  isOutdated: true,
  lastCommentAuthor: true,
  comments: true,
});

const threadCommentKeys = listKeys<DocumentThread['comments'][number]>({
  id: true,
  author: true,
  authorKind: true,
  body: true,
  createdAt: true,
  lastEditedAt: true,
});

const reviewKeys = listKeys<FeedbackDocument['reviews'][number]>({
  id: true,
  author: true,
  authorKind: true,
  state: true,
  body: true,
  lastEditedAt: true,
});

const commentKeys = listKeys<FeedbackDocument['comments'][number]>({
  id: true,
  author: true,
  body: true,
  lastEditedAt: true,
});

const otherCheckKeys = listKeys<Extract<DocumentCheck, { kind: 'other' }>>({
  kind: true,
  name: true,
  link: true,
});

const actionsCheckKeys = listKeys<ActionsCheck>({
  kind: true,
  name: true,
  link: true,
  workflowId: true,
  runId: true,
  jobId: true,
  attempt: true,
  headSha: true,
  event: true,
  log: true,
  base: true,
});

const logKeys = new Map(
  Object.entries({
    available: listKeys<Extract<DocumentLog, { state: 'available' }>>({
      state: true,
      tail: true,
      isCut: true,
      path: true,
    }),
    unavailable: listKeys<Extract<DocumentLog, { state: 'unavailable' }>>({
      state: true,
      reason: true,
    }),
  } satisfies Record<DocumentLog['state'], string[]>),
);

const baseKeys = new Map(
  Object.entries({
    'no-run': listKeys<Extract<BaseRun, { state: 'no-run' }>>({ state: true }),
    'no-job': listKeys<Extract<BaseRun, { state: 'no-job' }>>({
      state: true,
      runId: true,
      attempt: true,
      headSha: true,
      link: true,
    }),
    found: listKeys<Extract<BaseRun, { state: 'found' }>>({
      state: true,
      runId: true,
      jobId: true,
      attempt: true,
      headSha: true,
      link: true,
      conclusion: true,
      log: true,
    }),
  } satisfies Record<BaseRun['state'], string[]>),
);

const readNullable = <Value>(
  value: unknown,
  name: string,
  read: (value: unknown, name: string) => Value,
): Value | null => (value === null ? null : read(value, name));

// Refuses a key that the variant named by `state` does not have.
const rejectUnknownVariantKeys = (
  record: JsonRecord,
  keysByState: Map<string, string[]>,
  name: string,
): void => {
  const state = readString(record.state, `${name}.state`);
  const keys = keysByState.get(state);

  if (keys === undefined) {
    const states = [...keysByState.keys()];
    const choices = `${states.slice(0, -1).join(', ')} or ${String(states.at(-1))}`;

    throw new Error(`${name}.state is not ${choices}`);
  }

  rejectUnknownKeys(record, keys, name);
};

const rejectUnknownLogKeys = (value: unknown, name: string): void => {
  rejectUnknownVariantKeys(readRecord(value, name), logKeys, name);
};

const rejectUnknownBaseKeys = (value: unknown, name: string): void => {
  const base = readRecord(value, name);

  rejectUnknownVariantKeys(base, baseKeys, name);

  if (base.state === 'found') {
    readNullable(base.log, `${name}.log`, rejectUnknownLogKeys);
  }
};

const parsePullRequest = (value: unknown): Baseline['pullRequest'] => {
  const name = 'document.pullRequest';
  const pullRequest = readRecord(value, name);

  rejectUnknownKeys(pullRequest, pullRequestKeys, name);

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

const parseComment = (value: unknown, name: string, keys: string[]): BaselineComment => {
  const comment = readRecord(value, name);

  rejectUnknownKeys(comment, keys, name);

  return {
    id: readString(comment.id, `${name}.id`),
    body: readString(comment.body, `${name}.body`),
    lastEditedAt: readNullable(comment.lastEditedAt, `${name}.lastEditedAt`, readString),
  };
};

const parseThread = (value: unknown, name: string): BaselineThread => {
  const thread = readRecord(value, name);

  rejectUnknownKeys(thread, threadKeys, name);

  return {
    id: readString(thread.id, `${name}.id`),
    path: readString(thread.path, `${name}.path`),
    line: readNullable(thread.line, `${name}.line`, readNumber),
    isResolved: readBoolean(thread.isResolved, `${name}.isResolved`),
    comments: readList(thread.comments, `${name}.comments`).map((comment, index) =>
      parseComment(comment, `${name}.comments[${index}]`, threadCommentKeys),
    ),
  };
};

// A check outside GitHub Actions has no job to rerun, so the baseline leaves it out.
const parseCheck = (value: unknown, name: string): BaselineCheck[] => {
  const check = readRecord(value, name);
  const kind = readString(check.kind, `${name}.kind`);

  if (kind === 'other') {
    rejectUnknownKeys(check, otherCheckKeys, name);

    return [];
  }

  if (kind !== 'actions') {
    throw new Error(`${name}.kind is not actions or other`);
  }

  rejectUnknownKeys(check, actionsCheckKeys, name);
  rejectUnknownLogKeys(check.log, `${name}.log`);
  rejectUnknownBaseKeys(check.base, `${name}.base`);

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

  rejectOtherVersion(
    document,
    documentVersion,
    'document',
    'run fyr pr feedback <pr> --json again, and write the plan from the new document',
  );

  rejectUnknownKeys(document, documentKeys, 'document');

  return {
    pullRequest: parsePullRequest(document.pullRequest),
    threads: readList(document.threads, 'document.threads').map((thread, index) =>
      parseThread(thread, `document.threads[${index}]`),
    ),
    comments: readList(document.comments, 'document.comments').map((comment, index) =>
      parseComment(comment, `document.comments[${index}]`, commentKeys),
    ),
    reviews: readList(document.reviews, 'document.reviews').map((review, index) =>
      parseComment(review, `document.reviews[${index}]`, reviewKeys),
    ),
    checks: readList(document.failingChecks, 'document.failingChecks').flatMap((check, index) =>
      parseCheck(check, `document.failingChecks[${index}]`),
    ),
  };
};
