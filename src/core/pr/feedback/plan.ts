import { isAbsolute } from 'node:path';

import { readList, readNumber, readRecord, readString, rejectUnknownKeys } from './json.ts';

export type PublishMode = 'validated' | 'approved';

interface PlannedRerun {
  runId: number;
  jobId: number;
}

interface PlannedReply {
  threadId: string;
  body: string;
}

// The decisions of one publish. It names the read document it was judged from, and holds no state
// of the pull request itself.
export interface PublishPlan {
  document: { path: string; sha256: string };
  mode: PublishMode;
  push: string | undefined;
  body: string | undefined;
  reruns: PlannedRerun[];
  replies: PlannedReply[];
  summaryComment: string | undefined;
  resolves: string[];
}

const planKeys = [
  'document',
  'mode',
  'push',
  'body',
  'reruns',
  'replies',
  'summaryComment',
  'resolves',
];

const modes = new Map<string, PublishMode>([
  ['validated', 'validated'],
  ['approved', 'approved'],
]);

const digestPattern = /^[0-9a-f]{64}$/u;

const commitPattern = /^[0-9a-f]{40}$/u;

export const findDigestProblem = (digest: string, name: string): string | undefined =>
  digestPattern.test(digest)
    ? undefined
    : `${name} is not a SHA-256 digest of 64 lowercase hex digits`;

const readOptionalString = (value: unknown, name: string): string | undefined =>
  value === undefined ? undefined : readString(value, name);

// Publish hands each text to gh as a process argument, and the system cannot pass a NUL in one. A
// plan with it would fail at its send, after earlier writes landed. A lone surrogate has no UTF-8
// form, so the argument would carry U+FFFD in its place, and GitHub would get another text.
const readArgumentText = (value: unknown, name: string): string => {
  const text = readString(value, name);

  if (text.includes('\0')) {
    throw new Error(`${name} holds a NUL character, which no gh argument can carry`);
  }

  if (!text.isWellFormed()) {
    throw new Error(`${name} holds a lone UTF-16 surrogate, which gh would send as U+FFFD`);
  }

  return text;
};

const parseDocument = (value: unknown): PublishPlan['document'] => {
  const document = readRecord(value, 'plan.document');

  rejectUnknownKeys(document, ['path', 'sha256'], 'plan.document');

  const path = readString(document.path, 'plan.document.path');
  const sha256 = readString(document.sha256, 'plan.document.sha256');

  if (!isAbsolute(path)) {
    throw new Error('plan.document.path is not an absolute path');
  }

  const problem = findDigestProblem(sha256, 'plan.document.sha256');

  if (problem !== undefined) {
    throw new Error(problem);
  }

  return { path, sha256 };
};

const parseMode = (value: unknown): PublishMode => {
  const mode = modes.get(readString(value, 'plan.mode'));

  if (mode === undefined) {
    throw new Error('plan.mode is not validated or approved');
  }

  return mode;
};

// A short SHA can name another commit once the repository grows, so the plan names the whole one.
const parsePush = (value: unknown): string | undefined => {
  const push = readOptionalString(value, 'plan.push');
  const isFullCommit = push === undefined || commitPattern.test(push);

  if (!isFullCommit) {
    throw new Error('plan.push is not a full commit SHA of 40 lowercase hex digits');
  }

  return push;
};

// GitHub refuses a comment without text, and a refused write would stop a run after its push.
const readText = (value: unknown, name: string): string => {
  const text = readArgumentText(value, name);

  if (text.trim() === '') {
    throw new Error(`${name} is blank`);
  }

  return text;
};

// The position of the first entry that repeats an earlier one, with the position of that one.
const findRepeat = (keys: unknown[]): { first: number; second: number } | undefined => {
  const second = keys.findIndex((key, index) => keys.indexOf(key) < index);

  return second === -1 ? undefined : { first: keys.indexOf(keys[second]), second };
};

// A second rerun of one run clashes with the attempt that the first one started.
const parseReruns = (value: unknown): PlannedRerun[] => {
  const reruns = readList(value, 'plan.reruns').map((entry, index) => {
    const name = `plan.reruns[${index}]`;
    const rerun = readRecord(entry, name);

    rejectUnknownKeys(rerun, ['runId', 'jobId'], name);

    return {
      runId: readNumber(rerun.runId, `${name}.runId`),
      jobId: readNumber(rerun.jobId, `${name}.jobId`),
    };
  });

  const runIds = reruns.map((rerun) => rerun.runId);
  const repeat = findRepeat(runIds);

  if (repeat !== undefined) {
    throw new Error(
      `plan.reruns[${repeat.second}] reruns the run ${runIds[repeat.second]}, ` +
        `which plan.reruns[${repeat.first}] already reruns`,
    );
  }

  return reruns;
};

// Publish knows its own reply in a thread again as the one new comment there, so a thread takes one.
const parseReplies = (value: unknown): PlannedReply[] => {
  const replies = readList(value, 'plan.replies').map((entry, index) => {
    const name = `plan.replies[${index}]`;
    const reply = readRecord(entry, name);

    rejectUnknownKeys(reply, ['threadId', 'body'], name);

    return {
      threadId: readString(reply.threadId, `${name}.threadId`),
      body: readText(reply.body, `${name}.body`),
    };
  });

  const threadIds = replies.map((reply) => reply.threadId);
  const repeat = findRepeat(threadIds);

  if (repeat !== undefined) {
    throw new Error(
      `plan.replies[${repeat.second}] answers the thread ${threadIds[repeat.second]}, ` +
        `which plan.replies[${repeat.first}] already answers`,
    );
  }

  return replies;
};

const parseResolves = (value: unknown): string[] => {
  const resolves = readList(value, 'plan.resolves').map((entry, index) =>
    readString(entry, `plan.resolves[${index}]`),
  );

  const repeat = findRepeat(resolves);

  if (repeat !== undefined) {
    throw new Error(
      `plan.resolves[${repeat.second}] names the thread ${resolves[repeat.second]}, ` +
        `which plan.resolves[${repeat.first}] already names`,
    );
  }

  return resolves;
};

export const parsePlan = (value: unknown): PublishPlan => {
  const plan = readRecord(value, 'plan');

  rejectUnknownKeys(plan, planKeys, 'plan');

  const body = plan.body === undefined ? undefined : readArgumentText(plan.body, 'plan.body');

  const summaryComment =
    plan.summaryComment === undefined
      ? undefined
      : readText(plan.summaryComment, 'plan.summaryComment');

  return {
    document: parseDocument(plan.document),
    mode: parseMode(plan.mode),
    push: parsePush(plan.push),
    body,
    reruns: parseReruns(plan.reruns),
    replies: parseReplies(plan.replies),
    summaryComment,
    resolves: parseResolves(plan.resolves),
  };
};
