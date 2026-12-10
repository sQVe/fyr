import { Console, Effect } from 'effect';

import { describeProblems, findResultTag } from '../../../core/publish/publish.ts';
import type {
  Preview,
  PreviewResult,
  PublishError,
  PublishLockError,
  PublishReleaseError,
  PublishResult,
  SentResult,
  StopProblem,
} from '../../../core/publish/publish.ts';
import { describeError, findLastDefect, printLines, reportArgumentProblem } from '../../output.ts';
import { reportPrStop } from '../stop.ts';
import { findExitCode } from './exitCode.ts';
import type { PublishTag } from './exitCode.ts';

// What differs between the publish commands in what they print.
export interface PublishOutput<Write> {
  // The name of the command after `pr`.
  command: string;
  describePreview: (preview: Preview<Write>) => string;
  describeReports: (result: SentResult<Write>) => string;
  // Applied to everything that an argument, a read, git or gh can put into the output, as it leaves
  // the process.
  redact?: (text: string) => string;
}

// A line on stderr only explains the result, so a stderr that cannot be written must not take the
// result line and its exit code with it.
const explain = (line: Effect.Effect<unknown>): Effect.Effect<void> =>
  line.pipe(
    Effect.asVoid,
    Effect.catchDefect(() => Effect.void),
  );

const redact = <Write>(output: PublishOutput<Write>, text: string): string =>
  output.redact?.(text) ?? text;

const print = <Write>(output: PublishOutput<Write>, text: string): Effect.Effect<void> =>
  printLines(redact(output, text));

const explainStop = <Write>(output: PublishOutput<Write>, error: unknown): Effect.Effect<void> => {
  const message = redact(output, describeError(error));

  return explain(reportPrStop(output.command, message));
};

// The last line names what acts next, and the exit code says who acts.
const endWith = (tag: PublishTag): Effect.Effect<number> =>
  Console.log(`Result: ${tag}`).pipe(Effect.as(findExitCode(tag)));

// `line` says on stderr why the command could not run.
export const refuseToRun = (line: Effect.Effect<unknown>): Effect.Effect<number> =>
  explain(line).pipe(Effect.andThen(endWith('could-not-run')));

export const makeProblemReporter =
  <Write>(output: PublishOutput<Write>) =>
  (problem: string, usage: string): Effect.Effect<number> =>
    refuseToRun(reportArgumentProblem(redact(output, problem), usage));

const reportProblems = <Write>(
  output: PublishOutput<Write>,
  problems: StopProblem[],
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* print(output, describeProblems(problems));
    yield* explain(Console.error(`fyr: pr ${output.command} wrote nothing`));
  });

const reportPreview = <Write>(
  output: PublishOutput<Write>,
  preview: PreviewResult<Write>,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (preview.outcome === 'stopped') {
      yield* reportProblems(output, preview.problems);
    } else {
      yield* print(output, `Dry run: wrote nothing.\n${output.describePreview(preview)}`);
    }

    return yield* endWith(findResultTag(preview));
  });

const reportPublish = <Write>(
  output: PublishOutput<Write>,
  result: PublishResult<Write>,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (result.outcome === 'stopped') {
      yield* reportProblems(output, result.problems);
    } else {
      yield* print(output, output.describeReports(result));
    }

    if (result.outcome === 'halted') {
      yield* explain(Console.error(`fyr: pr ${output.command} stopped before it sent every write`));
    }

    return yield* endWith(findResultTag(result));
  });

const stopPublish =
  <Write>(output: PublishOutput<Write>) =>
  (error: unknown): Effect.Effect<number> =>
    explainStop(output, error).pipe(Effect.andThen(endWith('could-not-run')));

// A failure or a defect ends the command with exit 2 and its message. A lock that is not given back
// dies after the failure that ended the command, so the last defect says why it remains.
const stopOnFailure = <Write, Services>(
  output: PublishOutput<Write>,
  effect: Effect.Effect<number, { readonly message: string }, Services>,
): Effect.Effect<number, never, Services> => {
  const stop = stopPublish(output);

  return effect.pipe(Effect.catch(stop), Effect.catchCauseFilter(findLastDefect, stop));
};

export const runDryRun = <Write, Services>(
  output: PublishOutput<Write>,
  preview: Effect.Effect<PreviewResult<Write>, PublishError, Services>,
): Effect.Effect<number, never, Services> => {
  const reported = Effect.flatMap(preview, (result) => reportPreview(output, result));

  return stopOnFailure(output, reported);
};

// The writes went out, but the lock stayed. An unknown write still goes to the owner.
const reportStayedLock = <Write>(
  output: PublishOutput<Write>,
  error: PublishReleaseError,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    yield* print(output, error.reports);
    yield* explainStop(output, error);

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
    Effect.catchTag('PublishReleaseError', (error) => reportStayedLock(output, error)),
  );

  return stopOnFailure(output, reported);
};
