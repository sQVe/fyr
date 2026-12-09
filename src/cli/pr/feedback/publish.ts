import { Effect } from 'effect';

import type { Lock } from '../../../core/lock.ts';
import {
  describePreview,
  describeProblems,
  describeReports,
  previewPublish,
  publishFeedback,
} from '../../../core/pr/feedback/feedback.ts';
import type {
  PublishEffects,
  PublishProblem,
  PublishResult,
} from '../../../core/pr/feedback/feedback.ts';
import { parseDigestChoice } from '../../digest.ts';
import { describeError } from '../../output.ts';
import type { CliOutput } from '../../output.ts';
import type { CliEffects, RejectPrArguments } from '../pr.ts';
import { findLastDefect } from '../stop.ts';

// `digest` names the plan file that a dry run printed. Without it the run is a dry run.
interface PublishRequest {
  planPath: string;
  digest: string | undefined;
}

type ParsedRequest = PublishRequest | { problem: string };

type ParsedDigest = { digest: string | undefined } | { problem: string };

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

const reportStop = (problems: PublishProblem[], output: CliOutput): number => {
  output.stdout(describeProblems(problems));
  output.stderr('fyr: pr feedback publish wrote nothing\n');

  return 1;
};

const reportPublish = (result: PublishResult, output: CliOutput): number => {
  if (result.outcome === 'stopped') {
    return reportStop(result.problems, output);
  }

  output.stdout(describeReports(result));

  if (result.outcome === 'halted') {
    output.stderr('fyr: pr feedback publish stopped before it sent every write\n');

    return 1;
  }

  return 0;
};

const stopPublish = (message: string, output: CliOutput): number => {
  output.stderr(`fyr: pr feedback publish stopped: ${message}\n`);

  return 2;
};

const runDryRun = (planPath: string, output: CliOutput, effects: PublishEffects): number => {
  try {
    const preview = previewPublish(planPath, effects);

    if (preview.outcome === 'stopped') {
      return reportStop(preview.problems, output);
    }

    output.stdout(`Dry run: wrote nothing.\n${describePreview(preview)}`);

    return 0;
  } catch (error) {
    return stopPublish(describeError(error), output);
  }
};

const runPublish = (
  planPath: string,
  digest: string,
  output: CliOutput,
  effects: PublishEffects,
): Effect.Effect<number, never, Lock> => {
  const stop = (error: { message: string }) =>
    Effect.sync(() => stopPublish(describeError(error), output));

  return publishFeedback(planPath, digest, effects).pipe(
    Effect.flatMap((result) => Effect.sync(() => reportPublish(result, output))),
    Effect.catchTags({ PlatformError: stop, PublishLockError: stop }),
    Effect.catchCauseFilter(findLastDefect, (defect) =>
      Effect.sync(() => stopPublish(describeError(defect), output)),
    ),
  );
};

export const runPrFeedbackPublishCommand = (
  publishArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  rejectArguments: RejectPrArguments,
): Effect.Effect<number, never, Lock> => {
  const request = parsePublishArguments(publishArguments);

  if ('problem' in request) {
    return Effect.sync(() => rejectArguments(request.problem));
  }

  const { planPath, digest } = request;
  const { runGh, runGit, readFile, sleep } = effects;
  const publishEffects = { runGh, runGit, readFile, sleep };

  return digest === undefined
    ? Effect.sync(() => runDryRun(planPath, output, publishEffects))
    : runPublish(planPath, digest, output, publishEffects);
};
