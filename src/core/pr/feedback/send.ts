import type { RunGit } from '../../git.ts';
import {
  addPullRequestComment,
  isRefusedByGitHub,
  readConversationComments,
  readReviewThreads,
  replyToThread,
  rerunJob,
  resolveThread,
  updatePullRequestBody,
} from '../gh/gh.ts';
import type { PullRequestDetails, RunGh } from '../gh/gh.ts';
import { readRemoteHead } from './git.ts';
import { readLiveDetails } from './live.ts';
import type { LivePullRequest } from './live.ts';
import {
  checkBodyTarget,
  checkHeadTarget,
  checkRerun,
  checkSummaryTarget,
  recheckThread,
} from './preflight.ts';
import type { Checked, CheckedWrite, Problem, WriteState } from './preflight.ts';
import type { PlannedPush, PlannedWrites } from './writes.ts';

// `not sent` is a write that GitHub does not hold, and `unknown` one that it may hold.
type WriteOutcome = 'landed' | 'already' | 'not sent' | 'unknown';

export interface WriteReport {
  write: CheckedWrite;
  outcome: WriteOutcome;
}

export type SendResult =
  | { outcome: 'published'; reports: WriteReport[] }
  | { outcome: 'halted'; reports: WriteReport[]; reason: string };

export interface SendEffects {
  runGh: RunGh;
  runGit: RunGit;
  sleep: (milliseconds: number) => void;
}

interface SendContext {
  writes: PlannedWrites;
  live: LivePullRequest;
  effects: SendEffects;
}

// GitHub asks for at least one second between writes, to stay under its secondary rate limit.
const writePauseMilliseconds = 1000;

const toState = (checked: Checked): WriteState | Problem =>
  'state' in checked ? checked.state : checked;

const recheckPush = (push: PlannedPush, context: SendContext): WriteState | Problem => {
  const remoteHead = readRemoteHead(push.url, push.branch, context.effects.runGit);
  const baselineHead = context.writes.pullRequest.headRefOid;

  return checkHeadTarget(baselineHead, push.sha, remoteHead);
};

// The push goes first, so every later write expects the head that the plan pushes.
const checkPullRequest = (
  details: PullRequestDetails,
  writes: PlannedWrites,
): Problem | undefined => {
  const expectedHead = writes.push?.sha ?? writes.pullRequest.headRefOid;

  if (details.state !== 'open') {
    return { kind: 'drift', text: `the pull request is ${details.state}` };
  }

  if (details.headRefOid !== expectedHead) {
    return {
      kind: 'drift',
      text: `the head is ${details.headRefOid}, and the plan expects ${expectedHead}`,
    };
  }

  return undefined;
};

const recheckTarget = (
  write: Exclude<CheckedWrite, { kind: 'push' }>,
  writes: PlannedWrites,
  live: LivePullRequest,
  runGh: RunGh,
): WriteState | Problem => {
  const target = { repository: live.details.repository, number: writes.pullRequest.number };

  if (write.kind === 'body') {
    return toState(checkBodyTarget(write.from, write.to, live.details.body));
  }

  if (write.kind === 'rerun') {
    return toState(checkRerun(write.check, live, runGh));
  }

  if (write.kind === 'summaryComment') {
    const comments = readConversationComments(target, runGh);

    return toState(checkSummaryTarget(write, { ...live, comments }));
  }

  const threads = readReviewThreads(target, runGh);

  return toState(recheckThread(write, writes, { ...live, threads }));
};

// Reads the target of one write again and says whether it still holds the state of the document,
// or the state that the write leaves. A GitHub write also needs the pull request open at the head
// that the plan expects.
const recheck = (write: CheckedWrite, context: SendContext): WriteState | Problem => {
  const { writes, live, effects } = context;
  const { runGh } = effects;

  if (write.kind === 'push') {
    return recheckPush(write.push, context);
  }

  const details = readLiveDetails(writes, runGh);

  return (
    checkPullRequest(details, writes) ?? recheckTarget(write, writes, { ...live, details }, runGh)
  );
};

const send = (write: CheckedWrite, context: SendContext): void => {
  const { writes, live, effects } = context;
  const { runGh } = effects;
  const pullRequestId = writes.pullRequest.id;

  if (write.kind === 'push') {
    effects.runGit(write.push.gitArguments);
  } else if (write.kind === 'body') {
    updatePullRequestBody(pullRequestId, write.to, runGh);
  } else if (write.kind === 'rerun') {
    rerunJob(live.details.repository, write.check.jobId, runGh);
  } else if (write.kind === 'reply') {
    replyToThread(write.thread.id, write.body, runGh);
  } else if (write.kind === 'summaryComment') {
    addPullRequestComment(pullRequestId, write.body, runGh);
  } else {
    resolveThread(write.thread.id, runGh);
  }
};

const recheckAfterFailure = (
  write: CheckedWrite,
  context: SendContext,
): WriteState | Problem | undefined => {
  try {
    return recheck(write, context);
  } catch {
    return undefined;
  }
};

// A rerun, a reply or a summary comment that GitHub applies after a lost answer would be sent twice
// by a second run. Sending a body, a resolve or a leased push again changes nothing.
const isUnsafeToRepeat = (write: CheckedWrite): boolean =>
  write.kind === 'rerun' || write.kind === 'reply' || write.kind === 'summaryComment';

// A write whose call failed may still have landed, so its target is read again. GitHub may apply a
// write after the answer is lost, so a target that lacks it does not prove that it is absent.
const settleFailedWrite = (
  write: CheckedWrite,
  error: unknown,
  context: SendContext,
): WriteOutcome => {
  const state = recheckAfterFailure(write, context);

  if (state === 'already') {
    return 'landed';
  }

  // A target that changed in another way, or that cannot be read, may hold the write or not.
  if (state !== 'planned') {
    return 'unknown';
  }

  const mayLandLater = isUnsafeToRepeat(write) && !isRefusedByGitHub(error);

  return mayLandLater ? 'unknown' : 'not sent';
};

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const halt = (
  reports: WriteReport[],
  stopped: WriteReport,
  rest: CheckedWrite[],
  reason: string,
): SendResult => ({
  outcome: 'halted',
  reports: [...reports, stopped, ...rest.map((write) => ({ write, outcome: 'not sent' as const }))],
  reason,
});

// Sends the writes in their order and stops at the first one that drifted or failed. A failed read
// before the first write call is passed on, because nothing was sent then.
export const sendWrites = (
  checkedWrites: CheckedWrite[],
  writes: PlannedWrites,
  live: LivePullRequest,
  effects: SendEffects,
): SendResult => {
  const context = { writes, live, effects };
  const reports: WriteReport[] = [];
  let hasSent = false;

  for (const [index, write] of checkedWrites.entries()) {
    const rest = checkedWrites.slice(index + 1);
    let state: WriteState | Problem;

    // The pause comes before the read, so the read stays right before the write.
    if (hasSent) {
      effects.sleep(writePauseMilliseconds);
    }

    try {
      state = recheck(write, context);
    } catch (error) {
      if (!hasSent) {
        throw error;
      }

      return halt(reports, { write, outcome: 'not sent' }, rest, describeError(error));
    }

    if (state === 'already') {
      reports.push({ write, outcome: 'already' });

      continue;
    }

    if (state !== 'planned') {
      return halt(reports, { write, outcome: 'not sent' }, rest, state.text);
    }

    hasSent = true;

    try {
      send(write, context);
    } catch (error) {
      const outcome = settleFailedWrite(write, error, context);

      return halt(reports, { write, outcome }, rest, describeError(error));
    }

    reports.push({ write, outcome: 'landed' });
  }

  return { outcome: 'published', reports };
};
