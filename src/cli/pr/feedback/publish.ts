import { Effect } from 'effect';
import type { FileSystem } from 'effect';

import type { Git } from '../../../core/git.ts';
import type { Lock } from '../../../core/lock.ts';
import {
  describePreview,
  describeReports,
  previewPublish,
  publishFeedback,
} from '../../../core/pr/feedback/feedback.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import { parseDigestChoice } from '../../digest.ts';
import { parseOptions } from '../../options.ts';
import type { PrArgumentHandling } from '../pr.ts';
import { endWith, explain, runDryRun, runPublish } from '../publish/run.ts';

// `digest` names the plan file that a dry run printed. Without it the run is a dry run.
interface PublishRequest {
  planPath: string;
  digest: string | undefined;
}

type ParsedRequest = PublishRequest | { problem: string };

type PublishServices = Gh | Git | FileSystem.FileSystem;

const publishOptionNames = {
  values: ['--sha256'],
  flags: ['--dry-run'],
  missingValue: {
    '--sha256': '--sha256 needs the digest that --dry-run printed',
  },
} as const;

const parsePublishArguments = (publishArguments: string[]): ParsedRequest => {
  const parsed = parseOptions(publishArguments, publishOptionNames, 'pr feedback publish');

  if ('problem' in parsed) {
    return parsed;
  }

  const [planPath, extraArgument] = parsed.positionals;

  if (planPath === undefined) {
    return { problem: 'pr feedback publish needs a plan file' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr feedback publish` };
  }

  const digestChoice = parseDigestChoice(
    'pr feedback publish',
    parsed.flags.has('--dry-run'),
    parsed.values.get('--sha256'),
  );

  if ('problem' in digestChoice) {
    return digestChoice;
  }

  return { planPath, digest: digestChoice.digest };
};

const feedbackOutput = { command: 'feedback publish', describePreview, describeReports };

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

  return digest === undefined
    ? runDryRun(feedbackOutput, previewPublish(planPath))
    : runPublish(feedbackOutput, publishFeedback(planPath, digest));
};
