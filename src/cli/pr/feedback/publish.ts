import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../../core/git.ts';
import type { Lock } from '../../../core/lock.ts';
import {
  describePreview,
  describeProblems,
  describeReports,
  findResultTag,
  previewPublish,
  publishFeedback,
} from '../../../core/pr/feedback/feedback.ts';
import type {
  PreviewResult,
  PublishProblem,
  PublishReleaseError,
  PublishResult,
} from '../../../core/pr/feedback/feedback.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import { parseDigestChoice } from '../../digest.ts';
import { describeError, findLastDefect } from '../../output.ts';
import type { PrArgumentHandling } from '../pr.ts';
import { reportStop } from '../stop.ts';
import { findExitCode } from './exitCode.ts';
import type { PublishTag } from './exitCode.ts';

// `digest` names the plan file that a dry run printed. Without it the run is a dry run.
interface PublishRequest {
  planPath: string;
  digest: string | undefined;
}

type ParsedRequest = PublishRequest | { problem: string };

type ParsedDigest = { digest: string | undefined } | { problem: string };

type PublishServices = Gh | Git | FileSystem.FileSystem;

const isDigestAt = (publishArguments: string[], index: number): boolean =>
  publishArguments[index - 1] === '--sha256';

const parseDigest = (publishArguments: string[]): ParsedDigest => {
  const [first, repeat] = publishArguments.flatMap((argument, index) =>
    argument === '--sha256' ? [index] : [],
  );

  if (first === undefined) {
    return { digest: undefined };
  }

  if (repeat !== undefined) {
    return { problem: '--sha256 was given twice' };
  }

  const digest = publishArguments[first + 1];
  const hasValue = digest !== undefined && !digest.startsWith('--');

  if (!hasValue) {
    return { problem: '--sha256 needs the digest that --dry-run printed' };
  }

  return { digest };
};

const parsePublishArguments = (publishArguments: string[]): ParsedRequest => {
  const parsedDigest = parseDigest(publishArguments);

  if ('problem' in parsedDigest) {
    return parsedDigest;
  }

  const { digest } = parsedDigest;
  const isDryRun = publishArguments.includes('--dry-run');

  const others = publishArguments.filter((argument, index) => {
    const isOption = argument === '--dry-run' || argument === '--sha256';

    return !isOption && !isDigestAt(publishArguments, index);
  });

  const [planPath, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr feedback publish` };
  }

  if (planPath === undefined) {
    return { problem: 'pr feedback publish needs a plan file' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr feedback publish` };
  }

  const digestChoice = parseDigestChoice('pr feedback publish', isDryRun, digest);

  if ('problem' in digestChoice) {
    return digestChoice;
  }

  return { planPath, digest: digestChoice.digest };
};

// Each text ends with a line feed, and the console adds its own.
const printLines = (text: string): Effect.Effect<void> => Console.log(text.replace(/\n$/u, ''));

// A line on stderr only explains the result, so a stderr that cannot be written must not take the
// result line and its exit code with it.
const explain = (line: Effect.Effect<unknown>): Effect.Effect<void> =>
  line.pipe(
    Effect.asVoid,
    Effect.catchDefect(() => Effect.void),
  );

// The last line names what acts next, and the exit code says who acts.
const endWith = (tag: PublishTag): Effect.Effect<number> =>
  Console.log(`Result: ${tag}`).pipe(Effect.as(findExitCode(tag)));

const reportProblems = (problems: PublishProblem[]): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* printLines(describeProblems(problems));
    yield* explain(Console.error('fyr: pr feedback publish wrote nothing'));
  });

const reportPreview = (preview: PreviewResult): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (preview.outcome === 'stopped') {
      yield* reportProblems(preview.problems);
    } else {
      yield* printLines(`Dry run: wrote nothing.\n${describePreview(preview)}`);
    }

    return yield* endWith(findResultTag(preview));
  });

const reportPublish = (result: PublishResult): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (result.outcome === 'stopped') {
      yield* reportProblems(result.problems);
    } else {
      yield* printLines(describeReports(result));
    }

    if (result.outcome === 'halted') {
      yield* explain(Console.error('fyr: pr feedback publish stopped before it sent every write'));
    }

    return yield* endWith(findResultTag(result));
  });

const stopPublish = (error: unknown): Effect.Effect<number> =>
  explain(reportStop('feedback publish', describeError(error))).pipe(
    Effect.andThen(endWith('could-not-run')),
  );

// A failure or a defect ends the command with exit 2 and its message. A lock that is not given back
// dies after the failure that ended the command, so the last defect says why it remains.
const stopOnFailure = <Services>(
  effect: Effect.Effect<number, { readonly message: string }, Services>,
): Effect.Effect<number, never, Services> =>
  effect.pipe(Effect.catch(stopPublish), Effect.catchCauseFilter(findLastDefect, stopPublish));

const runDryRun = (planPath: string): Effect.Effect<number, never, PublishServices> =>
  stopOnFailure(Effect.flatMap(previewPublish(planPath), reportPreview));

// The writes went out, but the lock stayed. An unknown write still goes to the owner.
const reportStayedLock = (error: PublishReleaseError): Effect.Effect<number> =>
  Effect.gen(function* () {
    yield* printLines(error.reports);
    yield* explain(reportStop('feedback publish', error.message));

    const tag = error.tag === 'unknown' ? 'unknown' : 'could-not-run';

    return yield* endWith(tag);
  });

const runPublish = (
  planPath: string,
  digest: string,
): Effect.Effect<number, never, PublishServices | Lock> => {
  const reported = publishFeedback(planPath, digest).pipe(
    Effect.flatMap(reportPublish),
    Effect.catchTag('PublishReleaseError', reportStayedLock),
  );

  return stopOnFailure(reported);
};

export const runPrFeedbackPublishCommand = (
  publishArguments: string[],
  reportArgumentProblem: PrArgumentHandling['reportArgumentProblem'],
): Effect.Effect<number, never, PublishServices | Lock> => {
  const request = parsePublishArguments(publishArguments);

  if ('problem' in request) {
    return explain(reportArgumentProblem(request.problem)).pipe(
      Effect.andThen(endWith('could-not-run')),
    );
  }

  const { planPath, digest } = request;

  return digest === undefined ? runDryRun(planPath) : runPublish(planPath, digest);
};
