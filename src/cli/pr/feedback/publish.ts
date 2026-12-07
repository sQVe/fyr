import {
  describePreview,
  describeProblems,
  describeReports,
  findDigestProblem,
  previewPublish,
  publishFeedback,
} from '../../../core/pr/feedback/feedback.ts';
import type {
  PublishEffects,
  PublishProblem,
  PublishResult,
} from '../../../core/pr/feedback/feedback.ts';
import { describeError } from '../../output.ts';
import type { CliOutput } from '../../output.ts';
import type { CliEffects, RejectPrArguments } from '../pr.ts';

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

  const problem = findDigestProblem(digest, `'${digest}'`);

  if (problem !== undefined) {
    return { problem };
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

  if (isDryRun && digest !== undefined) {
    return { problem: 'pr feedback publish takes --dry-run or --sha256, not both' };
  }

  if (!isDryRun && digest === undefined) {
    return { problem: 'pr feedback publish needs --dry-run or --sha256 <digest>' };
  }

  return { planPath, digest };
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

const runPublishSteps = (
  request: PublishRequest,
  output: CliOutput,
  effects: PublishEffects,
): number => {
  const { planPath, digest } = request;

  if (digest !== undefined) {
    return reportPublish(publishFeedback(planPath, digest, effects), output);
  }

  const preview = previewPublish(planPath, effects);

  if (preview.outcome === 'stopped') {
    return reportStop(preview.problems, output);
  }

  output.stdout(`Dry run: wrote nothing.\n${describePreview(preview)}`);

  return 0;
};

const runPublish = (
  request: PublishRequest,
  output: CliOutput,
  effects: PublishEffects,
): number => {
  try {
    return runPublishSteps(request, output, effects);
  } catch (error) {
    output.stderr(`fyr: pr feedback publish stopped: ${describeError(error)}\n`);

    return 2;
  }
};

export const runPrFeedbackPublishCommand = (
  publishArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  rejectArguments: RejectPrArguments,
): number => {
  const request = parsePublishArguments(publishArguments);

  if ('problem' in request) {
    return rejectArguments(request.problem);
  }

  return runPublish(request, output, {
    runGh: effects.runGh,
    runGit: effects.runGit,
    readFile: (path) => effects.files.readFileSync(path),
    files: effects.files,
    sleep: effects.sleep,
  });
};
