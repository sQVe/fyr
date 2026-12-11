import { Duration, Effect, Result, Schema } from 'effect';
import type { FileSystem } from 'effect';

import { GitCommandError } from '../git.ts';
import type { Git } from '../git.ts';
import { isRefusedByGitHub } from '../pr/gh/gh.ts';
import type { Gh, GhCommandError, GhResponseError } from '../pr/gh/gh.ts';
import type { PublishInputError } from './json.ts';
import { readThatDied } from './targets.ts';
import type { StopProblem, WriteState } from './targets.ts';

// `not sent` is a write that GitHub does not hold, and `unknown` one that it may hold.
type WriteOutcome = 'landed' | 'already' | 'not sent' | 'unknown';

export interface WriteReport<Write> {
  write: Write;
  outcome: WriteOutcome;
}

// What stopped a run: a target that drifted, a write that the publish rules refuse or that no grant
// covers, a call that failed, or a write that cannot be seen.
type Stop = StopProblem['kind'] | 'failed-call' | 'unknown';

export type SendResult<Write> =
  | { outcome: 'published'; reports: WriteReport<Write>[] }
  | { outcome: 'halted'; reports: WriteReport<Write>[]; reason: string; stop: Stop };

// A failed read of a target.
export type ReadError =
  | GhCommandError
  | GhResponseError
  | GitCommandError
  | PublishInputError
  | WriteNotSentError;

type CallError = GhCommandError | GitCommandError | WriteNotSentError;

// What the reads and the writes of a publish command run on.
export type PublishServices = Gh | Git | FileSystem.FileSystem;

// What sends one write, and reads what it changes.
export interface WriteSender {
  // The state of the target right before the write, with every other condition that the write needs.
  recheck: Effect.Effect<WriteState | StopProblem, ReadError, PublishServices>;
  // The state of the target alone, which settles a write after a failed call.
  readTarget: Effect.Effect<WriteState | StopProblem, ReadError, PublishServices>;
  send: Effect.Effect<void, CallError, PublishServices>;
  // Whether a second run would send the write twice when the first one lands after a lost answer.
  isUnsafeToRepeat: boolean;
  // Waits until a sent write shows, and gives the reason that it is unknown otherwise. It pauses
  // itself, so no write pause follows it.
  confirm?: Effect.Effect<string | undefined, never, PublishServices>;
}

// The parts of a sender that every command shares for one kind of write.
export type Writer = Pick<WriteSender, 'send' | 'confirm' | 'isUnsafeToRepeat'>;

type SendCall =
  | { kind: 'sent' }
  | { kind: 'landedAfterFailure'; reason: string }
  | { kind: 'failed'; outcome: Exclude<WriteOutcome, 'landed'>; reason: string; stop: Stop }
  | { kind: 'notSent'; error: WriteNotSentError };

type WriteStep<Write> =
  | { kind: 'report'; report: WriteReport<Write>; isPauseDue: boolean }
  | { kind: 'end'; result: SendResult<Write> };

// Why a run stopped, as the reason it prints and the kind of the stop.
interface Halt {
  reason: string;
  stop: Stop;
}

// A writer knows that nothing went out. The push writer refuses a URL that git would rewrite, or
// cannot read the rules that rewrite it. The create writer of `pr publish` reports that gh refused a
// create because the pull request exists.
export class WriteNotSentError extends Schema.TaggedError<
  WriteNotSentError,
  { readonly brand: unique symbol }
>()('WriteNotSentError', {
  message: Schema.String,
  stop: Schema.Literals(['drift', 'refused', 'failed-call']),
}) {}

// GitHub asks for at least one second between writes, to stay under its secondary rate limit.
const writePause = Effect.sleep(Duration.seconds(1));

// git prints this status when it refuses a push because its lease does not hold.
const staleLeasePattern = /\[rejected\].*\(stale info\)/u;

// Only a push runs git.
const isRefusedLease = (error: CallError): boolean =>
  error instanceof GitCommandError && staleLeasePattern.test(error.message);

// After a failed call, only the target tells whether a write is in place. The pull request may have
// moved since, which does not undo the write. A read that fails or dies leaves the write unknown.
const readTargetAfterFailure = (
  sender: WriteSender,
): Effect.Effect<WriteState | StopProblem | undefined, never, PublishServices> =>
  sender.readTarget.pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.catchDefect(() => Effect.undefined),
  );

// A write whose call failed may still have landed, so its target is read again. GitHub may apply a
// write after the answer is lost, so a target that lacks it does not prove that it is absent.
const settleFailedWrite = Effect.fn('settleFailedWrite')(function* (
  sender: WriteSender,
  error: CallError,
): Effect.fn.Return<WriteOutcome, never, PublishServices> {
  if (isRefusedLease(error) || isRefusedByGitHub(error)) {
    return 'not sent';
  }

  const state = yield* readTargetAfterFailure(sender);

  if (state === 'already') {
    return 'landed';
  }

  // A target that changed in another way, or that cannot be read, may hold the write or not.
  if (state !== 'planned') {
    return 'unknown';
  }

  return sender.isUnsafeToRepeat ? 'unknown' : 'not sent';
});

const halt = <Write>(
  reports: WriteReport<Write>[],
  stopped: WriteReport<Write>,
  rest: Write[],
  { reason, stop }: Halt,
): WriteStep<Write> => {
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

// After a write call that failed but landed, the run sends nothing more. Each later write that is
// in place already is `already`, and the run ends as published when every one of them is.
const settleRest = Effect.fn('settleRest')(function* <Write>(
  reports: WriteReport<Write>[],
  rest: Write[],
  reason: string,
  findSender: (write: Write) => WriteSender,
): Effect.fn.Return<SendResult<Write>, never, PublishServices> {
  const restReports = yield* Effect.forEach(rest, (write) =>
    Effect.map(readTargetAfterFailure(findSender(write)), (state): WriteReport<Write> => {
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
  sender: WriteSender,
): Effect.fn.Return<SendCall, never, PublishServices> {
  const call = yield* Effect.result(sender.send);

  if (Result.isSuccess(call)) {
    return { kind: 'sent' };
  }

  const error = call.failure;
  const reason = error.message;

  // The writer knows that nothing went out, so no target needs a read.
  if (error instanceof WriteNotSentError) {
    return { kind: 'notSent', error };
  }

  const outcome = yield* settleFailedWrite(sender, error);

  if (outcome === 'landed') {
    return { kind: 'landedAfterFailure', reason };
  }

  const stop = outcome === 'unknown' ? 'unknown' : 'failed-call';

  return { kind: 'failed', outcome, reason, stop };
});

const hasSent = <Write>(reports: WriteReport<Write>[]): boolean =>
  reports.some(({ outcome }) => outcome === 'landed');

// Reads the target of one write again and sends the write when it is still planned. A failed read
// before the first write call is passed on, because nothing was sent then. After it, a read that
// fails or dies stops the run, so the writes that landed are still reported.
const recheckAndSend = Effect.fn('recheckAndSend')(function* <Write>(
  write: Write,
  rest: Write[],
  reports: WriteReport<Write>[],
  findSender: (write: Write) => WriteSender,
): Effect.fn.Return<WriteStep<Write>, ReadError, PublishServices> {
  const sender = findSender(write);

  const checked = hasSent(reports)
    ? yield* Effect.result(sender.recheck).pipe(Effect.catchDefect(readThatDied))
    : Result.succeed(yield* sender.recheck);

  if (Result.isFailure(checked)) {
    const reason = checked.failure.message;

    return halt(reports, { write, outcome: 'not sent' }, rest, { reason, stop: 'failed-call' });
  }

  const state = checked.success;

  if (state === 'already') {
    return { kind: 'report', report: { write, outcome: 'already' }, isPauseDue: false };
  }

  if (state !== 'planned') {
    return halt(reports, { write, outcome: 'not sent' }, rest, {
      reason: state.text,
      stop: state.kind,
    });
  }

  const call = yield* sendOne(sender);

  if (call.kind === 'notSent') {
    // A read that fails before the first write call is passed on, as in the recheck.
    if (call.error.stop === 'failed-call' && !hasSent(reports)) {
      return yield* call.error;
    }

    return halt(reports, { write, outcome: 'not sent' }, rest, {
      reason: call.error.message,
      stop: call.error.stop,
    });
  }

  if (call.kind === 'failed') {
    return halt(reports, { write, outcome: call.outcome }, rest, call);
  }

  const confirmProblem = sender.confirm === undefined ? undefined : yield* sender.confirm;

  if (confirmProblem !== undefined) {
    return halt(reports, { write, outcome: 'unknown' }, rest, {
      reason: confirmProblem,
      stop: 'unknown',
    });
  }

  const report: WriteReport<Write> = { write, outcome: 'landed' };

  if (call.kind === 'landedAfterFailure') {
    const result = yield* settleRest([...reports, report], rest, call.reason, findSender);

    return { kind: 'end', result };
  }

  return { kind: 'report', report, isPauseDue: sender.confirm === undefined };
});

// Sends the writes in their order and stops at the first one that drifted or failed.
export const sendWrites: <Write>(
  writes: Write[],
  findSender: (write: Write) => WriteSender,
) => Effect.Effect<SendResult<Write>, ReadError, PublishServices> = Effect.fn('sendWrites')(
  function* <Write>(writes: Write[], findSender: (write: Write) => WriteSender) {
    const reports: WriteReport<Write>[] = [];
    let isPauseDue = false;

    for (const [index, write] of writes.entries()) {
      // The pause comes before the read, so the read stays right before the write.
      if (isPauseDue) {
        yield* writePause;
      }

      const rest = writes.slice(index + 1);
      const step = yield* recheckAndSend(write, rest, reports, findSender);

      if (step.kind === 'end') {
        return step.result;
      }

      reports.push(step.report);
      isPauseDue = step.isPauseDue;
    }

    return { outcome: 'published' as const, reports };
  },
);
