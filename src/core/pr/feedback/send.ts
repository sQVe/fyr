import { Duration, Effect, Result } from 'effect';

import { Git, GitCommandError } from '../../git.ts';
import type { Gh, GhCommandError, PullRequestDetails } from '../gh/gh.ts';
import {
  addPullRequestComment,
  isRefusedByGitHub,
  readConversationComments,
  readReviews,
  readReviewThreads,
  replyToThread,
  rerunJob,
  resolveThread,
  updatePullRequestBody,
} from '../gh/gh.ts';
import { readRemoteHead } from './git.ts';
import type { PublishInputError } from './json.ts';
import { readLiveDetails } from './live.ts';
import type { GhFailure, LivePullRequest } from './live.ts';
import {
  checkBodyTarget,
  checkHeadTarget,
  checkOpen,
  checkRerun,
  checkSummaryTarget,
  findPushRewrite,
  recheckThread,
} from './targets.ts';
import type { Checked, CheckedWrite, Problem, WriteState } from './targets.ts';
import type { PlannedPush, PlannedWrites } from './writes.ts';

// `not sent` is a write that GitHub does not hold, and `unknown` one that it may hold.
type WriteOutcome = 'landed' | 'already' | 'not sent' | 'unknown';

export interface WriteReport {
  write: CheckedWrite;
  outcome: WriteOutcome;
}

// What stopped a run: a target that drifted, a write that the publish rules refuse, a call that
// failed, or a push that the pull request does not show.
type Stop = 'drift' | 'refused' | 'failed-call' | 'unknown';

export type SendResult =
  | { outcome: 'published'; reports: WriteReport[] }
  | { outcome: 'halted'; reports: WriteReport[]; reason: string; stop: Stop };

// A failed read of a target or of the pull request.
type ReadError = GhFailure | GitCommandError | PublishInputError;

type CallError = GhCommandError | GitCommandError;

interface SendContext {
  writes: PlannedWrites;
  live: LivePullRequest;
}

type SendCall =
  | { kind: 'sent' }
  | { kind: 'landedAfterFailure'; reason: string }
  | { kind: 'failed'; outcome: Exclude<WriteOutcome, 'landed'>; reason: string };

type WriteStep = { kind: 'report'; report: WriteReport } | { kind: 'end'; result: SendResult };

// Why a run stopped, as the reason it prints and the kind of the stop.
interface Halt {
  reason: string;
  stop: Stop;
}

// GitHub asks for at least one second between writes, to stay under its secondary rate limit.
const writePauseSeconds = 1;

const writePause = Effect.sleep(Duration.seconds(writePauseSeconds));

const toState = (checked: Checked): WriteState | Problem =>
  'state' in checked ? checked.state : checked;

const recheckPush = Effect.fn('recheckPush')(function* (
  push: PlannedPush,
  context: SendContext,
): Effect.fn.Return<WriteState | Problem, GitCommandError, Git> {
  const [rewrite] = yield* findPushRewrite(push);

  if (rewrite !== undefined) {
    return rewrite;
  }

  const remoteHead = yield* readRemoteHead(push.url, push.branch);
  const baselineHead = context.writes.pullRequest.headRefOid;

  return checkHeadTarget(baselineHead, push.sha, remoteHead);
});

// The push goes first, so every later write expects the head that the plan pushes.
const checkPullRequest = (
  details: PullRequestDetails,
  writes: PlannedWrites,
): Problem | undefined => {
  const expectedHead = writes.push?.sha ?? writes.pullRequest.headRefOid;

  if (details.headRefOid !== expectedHead) {
    return {
      kind: 'drift',
      text: `the head is ${details.headRefOid}, and the plan expects ${expectedHead}`,
    };
  }

  return undefined;
};

// Reads the target of one write again and says whether it still holds the state of the document,
// or the state that the write leaves.
const readTarget = Effect.fn('readTarget')(function* (
  write: CheckedWrite,
  context: SendContext,
): Effect.fn.Return<WriteState | Problem, ReadError, Gh | Git> {
  const { writes, live } = context;
  const target = { repository: live.details.repository, number: writes.pullRequest.number };

  if (write.kind === 'push') {
    return yield* recheckPush(write.push, context);
  }

  if (write.kind === 'body') {
    const { body } = yield* readLiveDetails(writes);

    return toState(checkBodyTarget(write.from, write.to, body));
  }

  if (write.kind === 'rerun') {
    return toState(yield* checkRerun(write.check, live));
  }

  if (write.kind === 'summaryComment') {
    const comments = yield* readConversationComments(target);
    const reviews = yield* readReviews(target);

    return toState(checkSummaryTarget(write, { ...live, comments, reviews }));
  }

  const threads = yield* readReviewThreads(target);

  return toState(recheckThread(write, writes, { ...live, threads }));
});

// A write also needs the pull request open, and a GitHub write needs it at the head that the plan
// expects. The pull request is read after the target, so that read stays right before the write.
const recheck = Effect.fn('recheck')(function* (
  write: CheckedWrite,
  context: SendContext,
): Effect.fn.Return<WriteState | Problem, ReadError, Gh | Git> {
  const state = yield* readTarget(write, context);

  if (typeof state !== 'string') {
    return state;
  }

  const details = yield* readLiveDetails(context.writes);
  const headProblem = write.kind === 'push' ? undefined : checkPullRequest(details, context.writes);

  return checkOpen(details) ?? headProblem ?? state;
});

// A push runs in the C locale, so `staleLeasePattern` can read the status that git prints.
const untranslated = { LC_ALL: 'C' };

const send = (
  write: CheckedWrite,
  context: SendContext,
): Effect.Effect<void, CallError, Gh | Git> => {
  const { writes, live } = context;
  const pullRequestId = writes.pullRequest.id;

  if (write.kind === 'push') {
    const { gitArguments } = write.push;

    return Effect.flatMap(Effect.service(Git), (git) =>
      Effect.asVoid(git.run(gitArguments, untranslated)),
    );
  }

  if (write.kind === 'body') {
    return updatePullRequestBody(pullRequestId, write.to);
  }

  if (write.kind === 'rerun') {
    return rerunJob(live.details.repository, write.check.jobId);
  }

  if (write.kind === 'reply') {
    return replyToThread(write.thread.id, write.body);
  }

  if (write.kind === 'summaryComment') {
    return addPullRequestComment(pullRequestId, write.body);
  }

  return resolveThread(write.thread.id);
};

// After a failed call, only the target tells whether a write is in place. The pull request may have
// moved since, which does not undo the write. A read that fails or dies leaves the write unknown.
const readTargetAfterFailure = (
  write: CheckedWrite,
  context: SendContext,
): Effect.Effect<WriteState | Problem | undefined, never, Gh | Git> =>
  readTarget(write, context).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.catchDefect(() => Effect.undefined),
  );

// A rerun, a reply or a summary comment that GitHub applies after a lost answer would be sent twice
// by a second run. Sending a body, a resolve or a leased push again changes nothing.
const isUnsafeToRepeat = (write: CheckedWrite): boolean =>
  write.kind === 'rerun' || write.kind === 'reply' || write.kind === 'summaryComment';

// git prints this status when it refuses a push because its lease does not hold. The push runs in
// the C locale, so git does not translate it.
const staleLeasePattern = /\[rejected\].*\(stale info\)/u;

// Only a push runs git.
const isRefusedLease = (error: CallError): boolean =>
  error instanceof GitCommandError && staleLeasePattern.test(error.message);

// A write whose call failed may still have landed, so its target is read again. GitHub may apply a
// write after the answer is lost, so a target that lacks it does not prove that it is absent.
const settleFailedWrite = Effect.fn('settleFailedWrite')(function* (
  write: CheckedWrite,
  error: CallError,
  context: SendContext,
): Effect.fn.Return<WriteOutcome, never, Gh | Git> {
  if (isRefusedLease(error) || isRefusedByGitHub(error)) {
    return 'not sent';
  }

  const state = yield* readTargetAfterFailure(write, context);

  if (state === 'already') {
    return 'landed';
  }

  // A target that changed in another way, or that cannot be read, may hold the write or not.
  if (state !== 'planned') {
    return 'unknown';
  }

  return isUnsafeToRepeat(write) ? 'unknown' : 'not sent';
});

const halt = (
  reports: WriteReport[],
  stopped: WriteReport,
  rest: CheckedWrite[],
  { reason, stop }: Halt,
): WriteStep => {
  const notSent = rest.map((write) => ({ write, outcome: 'not sent' as const }));

  return {
    kind: 'end',
    result: {
      outcome: 'halted',
      reports: [...reports, stopped, ...notSent],
      reason,
      stop,
    },
  };
};

// A read that dies after the push gives a reason like a failed read, so the push stays unknown
// instead of ending the run.
const readThatDied = (
  defect: unknown,
): Effect.Effect<Result.Result<never, { message: string }>> => {
  const message = defect instanceof Error ? defect.message : String(defect);

  return Effect.succeed(Result.fail({ message }));
};

// GitHub moves the head of the pull request a moment after a push, and at times only seconds later.
// The pauses before each read of that head add up to 15 seconds.
const pushConfirmReads = 4;

const pushConfirmPauses = Array.from({ length: pushConfirmReads }, (_, index) =>
  Duration.seconds(writePauseSeconds * 2 ** index),
);

// git reports on the branch that it pushed to, so a push counts as landed only once the pull request
// shows its commit. A read that fails or dies is read again after the next pause, because a rate
// limit or a lost answer can pass. It returns the reason that the push is unknown, if any.
const confirmPush = Effect.fn('confirmPush')(function* (
  push: PlannedPush,
  context: SendContext,
): Effect.fn.Return<string | undefined, never, Gh> {
  let reason = '';

  for (const pause of pushConfirmPauses) {
    yield* Effect.sleep(pause);

    const read = yield* Effect.result(readLiveDetails(context.writes)).pipe(
      Effect.catchDefect(readThatDied),
    );

    if (Result.isFailure(read)) {
      reason = read.failure.message;
    } else if (read.success.headRefOid === push.sha) {
      return undefined;
    } else {
      reason = `the head of the pull request is ${read.success.headRefOid} after the push of ${push.sha}`;
    }
  }

  return reason;
});

// After a write call that failed but landed, the run sends nothing more. Each later write that is
// in place already is `already`, and the run ends as published when every one of them is.
const settleRest = Effect.fn('settleRest')(function* (
  reports: WriteReport[],
  rest: CheckedWrite[],
  reason: string,
  context: SendContext,
): Effect.fn.Return<SendResult, never, Gh | Git> {
  const restReports = yield* Effect.forEach(rest, (write) =>
    Effect.map(readTargetAfterFailure(write, context), (state): WriteReport => {
      const outcome = state === 'already' ? 'already' : 'not sent';

      return { write, outcome };
    }),
  );

  const allReports = [...reports, ...restReports];
  const isAllInPlace = restReports.every(({ outcome }) => outcome === 'already');

  return isAllInPlace
    ? { outcome: 'published', reports: allReports }
    : { outcome: 'halted', reports: allReports, reason, stop: 'failed-call' };
});

const sendOne = Effect.fn('sendOne')(function* (
  write: CheckedWrite,
  context: SendContext,
): Effect.fn.Return<SendCall, never, Gh | Git> {
  const call = yield* Effect.result(send(write, context));

  if (Result.isSuccess(call)) {
    return { kind: 'sent' };
  }

  const error = call.failure;
  const outcome = yield* settleFailedWrite(write, error, context);
  const reason = error.message;

  return outcome === 'landed'
    ? { kind: 'landedAfterFailure', reason }
    : { kind: 'failed', outcome, reason };
});

const hasSent = (reports: WriteReport[]): boolean =>
  reports.some(({ outcome }) => outcome === 'landed');

// `confirmPush` has paused after a push already.
const isPauseDue = (reports: WriteReport[]): boolean => {
  const last = reports.at(-1);

  return last?.outcome === 'landed' && last.write.kind !== 'push';
};

// Reads the target of one write again and sends the write when it is still planned. A failed read
// before the first write call is passed on, because nothing was sent then. After it, a read that
// fails or dies stops the run, so the writes that landed are still reported.
const recheckAndSend = Effect.fn('recheckAndSend')(function* (
  write: CheckedWrite,
  rest: CheckedWrite[],
  reports: WriteReport[],
  context: SendContext,
): Effect.fn.Return<WriteStep, ReadError, Gh | Git> {
  const checked = hasSent(reports)
    ? yield* Effect.result(recheck(write, context)).pipe(Effect.catchDefect(readThatDied))
    : Result.succeed(yield* recheck(write, context));

  if (Result.isFailure(checked)) {
    const reason = checked.failure.message;

    return halt(reports, { write, outcome: 'not sent' }, rest, { reason, stop: 'failed-call' });
  }

  const state = checked.success;

  if (state === 'already') {
    return { kind: 'report', report: { write, outcome: 'already' } };
  }

  if (state !== 'planned') {
    return halt(reports, { write, outcome: 'not sent' }, rest, {
      reason: state.text,
      stop: state.kind,
    });
  }

  const call = yield* sendOne(write, context);

  if (call.kind === 'failed') {
    const stop = call.outcome === 'unknown' ? 'unknown' : 'failed-call';

    return halt(reports, { write, outcome: call.outcome }, rest, { reason: call.reason, stop });
  }

  const pushProblem = write.kind === 'push' ? yield* confirmPush(write.push, context) : undefined;

  if (pushProblem !== undefined) {
    return halt(reports, { write, outcome: 'unknown' }, rest, {
      reason: pushProblem,
      stop: 'unknown',
    });
  }

  const report: WriteReport = { write, outcome: 'landed' };

  if (call.kind === 'landedAfterFailure') {
    const result = yield* settleRest([...reports, report], rest, call.reason, context);

    return { kind: 'end', result };
  }

  return { kind: 'report', report };
});

// Sends the writes in their order and stops at the first one that drifted or failed.
export const sendWrites = Effect.fn('sendWrites')(function* (
  checkedWrites: CheckedWrite[],
  writes: PlannedWrites,
  live: LivePullRequest,
): Effect.fn.Return<SendResult, ReadError, Gh | Git> {
  const context = { writes, live };
  const reports: WriteReport[] = [];

  for (const [index, write] of checkedWrites.entries()) {
    // The pause comes before the read, so the read stays right before the write.
    if (isPauseDue(reports)) {
      yield* writePause;
    }

    const rest = checkedWrites.slice(index + 1);
    const step = yield* recheckAndSend(write, rest, reports, context);

    if (step.kind === 'end') {
      return step.result;
    }

    reports.push(step.report);
  }

  return { outcome: 'published', reports };
});
