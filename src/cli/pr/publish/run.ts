import { Console, Effect } from 'effect';

import { describeProblems, findResultTag } from '../../../core/publish/publish.ts';
import type {
  Preview,
  PreviewResult,
  PublishError,
  PublishLockError,
  PublishReleaseError,
  PublishResult,
  SendResult,
  StopProblem,
} from '../../../core/publish/publish.ts';
import { findLastDefect, printLines } from '../../output.ts';
import { reportPrStop } from '../stop.ts';
import { findExitCode } from './exitCode.ts';
import type { PublishTag } from './exitCode.ts';

// What differs between the publish commands in what they print.
export interface PublishOutput<Write> {
  // The name of the command after `pr`.
  command: string;
  describePreview: (preview: Preview<Write>) => string;
  describeReports: (result: SendResult<Write>) => string;
}

// A line on stderr only explains the result, so a stderr that cannot be written must not take the
// result line and its exit code with it.
export const explain = (line: Effect.Effect<unknown>): Effect.Effect<void> =>
  line.pipe(
    Effect.asVoid,
    Effect.catchDefect(() => Effect.void),
  );

// The last line names what acts next, and the exit code says who acts.
export const endWith = (tag: PublishTag): Effect.Effect<number> =>
  Console.log(`Result: ${tag}`).pipe(Effect.as(findExitCode(tag)));

const reportProblems = (command: string, problems: StopProblem[]): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* printLines(describeProblems(problems));
    yield* explain(Console.error(`fyr: pr ${command} wrote nothing`));
  });

const reportPreview = <Write>(
  output: PublishOutput<Write>,
  preview: PreviewResult<Write>,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (preview.outcome === 'stopped') {
      yield* reportProblems(output.command, preview.problems);
    } else {
      yield* printLines(`Dry run: wrote nothing.\n${output.describePreview(preview)}`);
    }

    return yield* endWith(findResultTag(preview));
  });

const reportPublish = <Write>(
  output: PublishOutput<Write>,
  result: PublishResult<Write>,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (result.outcome === 'stopped') {
      yield* reportProblems(output.command, result.problems);
    } else {
      yield* printLines(output.describeReports(result));
    }

    if (result.outcome === 'halted') {
      yield* explain(Console.error(`fyr: pr ${output.command} stopped before it sent every write`));
    }

    return yield* endWith(findResultTag(result));
  });

const stopPublish =
  (command: string) =>
  (error: unknown): Effect.Effect<number> =>
    explain(reportPrStop(command, error)).pipe(Effect.andThen(endWith('could-not-run')));

// A failure or a defect ends the command with exit 2 and its message. A lock that is not given back
// dies after the failure that ended the command, so the last defect says why it remains.
const stopOnFailure = <Services>(
  command: string,
  effect: Effect.Effect<number, { readonly message: string }, Services>,
): Effect.Effect<number, never, Services> => {
  const stop = stopPublish(command);

  return effect.pipe(Effect.catch(stop), Effect.catchCauseFilter(findLastDefect, stop));
};

export const runDryRun = <Write, Services>(
  output: PublishOutput<Write>,
  preview: Effect.Effect<PreviewResult<Write>, PublishError, Services>,
): Effect.Effect<number, never, Services> => {
  const reported = Effect.flatMap(preview, (result) => reportPreview(output, result));

  return stopOnFailure(output.command, reported);
};

// The writes went out, but the lock stayed. An unknown write still goes to the owner.
const reportStayedLock = (command: string, error: PublishReleaseError): Effect.Effect<number> =>
  Effect.gen(function* () {
    yield* printLines(error.reports);
    yield* explain(reportPrStop(command, error));

    const tag = error.tag === 'unknown' ? 'unknown' : 'could-not-run';

    return yield* endWith(tag);
  });

export const runPublish = <Write, Services>(
  output: PublishOutput<Write>,
  publish: Effect.Effect<
    PublishResult<Write>,
    PublishError | PublishLockError | PublishReleaseError,
    Services
  >,
): Effect.Effect<number, never, Services> => {
  const reported = publish.pipe(
    Effect.flatMap((result) => reportPublish(output, result)),
    Effect.catchTag('PublishReleaseError', (error) => reportStayedLock(output.command, error)),
  );

  return stopOnFailure(output.command, reported);
};
