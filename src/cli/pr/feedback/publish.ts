import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../../core/git.ts';
import type { Lock } from '../../../core/lock.ts';
import {
  describePreview,
  describeProblems,
  describeReports,
  previewPublish,
  publishFeedback,
} from '../../../core/pr/feedback/feedback.ts';
import type { PublishProblem, PublishResult } from '../../../core/pr/feedback/feedback.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import { parseDigestChoice } from '../../digest.ts';
import { describeError, findLastDefect } from '../../output.ts';
import type { PrArgumentHandling } from '../pr.ts';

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

const reportStop = (problems: PublishProblem[]): Effect.Effect<number> =>
  Effect.gen(function* () {
    yield* printLines(describeProblems(problems));
    yield* Console.error('fyr: pr feedback publish wrote nothing');

    return 1;
  });

const reportPublish = (result: PublishResult): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (result.outcome === 'stopped') {
      return yield* reportStop(result.problems);
    }

    yield* printLines(describeReports(result));

    if (result.outcome === 'halted') {
      yield* Console.error('fyr: pr feedback publish stopped before it sent every write');

      return 1;
    }

    return 0;
  });

const stopPublish = (error: unknown): Effect.Effect<number> =>
  Console.error(`fyr: pr feedback publish stopped: ${describeError(error)}`).pipe(Effect.as(2));

// A failure or a defect ends the command with exit 2 and its message. A lock that is not given back
// dies after the failure that ended the command, so the last defect says why it remains.
const stopOnFailure = <Services>(
  effect: Effect.Effect<number, { readonly message: string }, Services>,
): Effect.Effect<number, never, Services> =>
  effect.pipe(Effect.catch(stopPublish), Effect.catchCauseFilter(findLastDefect, stopPublish));

const runDryRun = (planPath: string): Effect.Effect<number, never, PublishServices> =>
  stopOnFailure(
    Effect.gen(function* () {
      const preview = yield* previewPublish(planPath);

      if (preview.outcome === 'stopped') {
        return yield* reportStop(preview.problems);
      }

      yield* printLines(`Dry run: wrote nothing.\n${describePreview(preview)}`);

      return 0;
    }),
  );

const runPublish = (
  planPath: string,
  digest: string,
): Effect.Effect<number, never, PublishServices | Lock> =>
  stopOnFailure(Effect.flatMap(publishFeedback(planPath, digest), reportPublish));

export const runPrFeedbackPublishCommand = (
  publishArguments: string[],
  reportArgumentProblem: PrArgumentHandling['reportArgumentProblem'],
): Effect.Effect<number, never, PublishServices | Lock> => {
  const request = parsePublishArguments(publishArguments);

  if ('problem' in request) {
    return reportArgumentProblem(request.problem);
  }

  const { planPath, digest } = request;

  return digest === undefined ? runDryRun(planPath) : runPublish(planPath, digest);
};
