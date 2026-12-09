import { isAbsolute } from 'node:path';

import { findDigestProblem } from '../../digest.ts';
import {
  listKeys,
  readList,
  readNumber,
  readRecord,
  readString,
  rejectOtherVersion,
  rejectUnknownKeys,
} from './json.ts';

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

const planVersion = 1;

const planKeys = listKeys<PublishPlan & { version: typeof planVersion }>({
  version: true,
  document: true,
  mode: true,
  push: true,
  body: true,
  reruns: true,
  replies: true,
  summaryComment: true,
  resolves: true,
});

const modes = new Map<string, PublishMode>([
  ['validated', 'validated'],
  ['approved', 'approved'],
]);

const commitPattern = /^[0-9a-f]{40}$/u;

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

// A rerun is for the head that was judged, and a push replaces that head.
const rejectPushWithReruns = (plan: PublishPlan): void => {
  const pushesAndReruns = plan.push !== undefined && plan.reruns.length > 0;

  if (pushesAndReruns) {
    throw new Error(
      'plan.reruns cannot go with plan.push, because the push replaces the head that the jobs ran for',
    );
  }
};

export const parsePlan = (value: unknown): PublishPlan => {
  const record = readRecord(value, 'plan');

  rejectOtherVersion(
    record,
    planVersion,
    'plan',
    `write the plan again with version ${planVersion}, and run fyr pr feedback publish <plan> --dry-run again`,
  );

  rejectUnknownKeys(record, planKeys, 'plan');

  const body = record.body === undefined ? undefined : readArgumentText(record.body, 'plan.body');

  const summaryComment =
    record.summaryComment === undefined
      ? undefined
      : readText(record.summaryComment, 'plan.summaryComment');

  const plan = {
    document: parseDocument(record.document),
    mode: parseMode(record.mode),
    push: parsePush(record.push),
    body,
    reruns: parseReruns(record.reruns),
    replies: parseReplies(record.replies),
    summaryComment,
    resolves: parseResolves(record.resolves),
  };

  rejectPushWithReruns(plan);

  return plan;
};
