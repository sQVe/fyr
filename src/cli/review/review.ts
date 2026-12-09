import { Console, Effect } from 'effect';

import {
  isReviewStatus,
  readFindingsFile,
  readVerdictsFile,
  recordReview,
  recordVerdicts,
} from '../../core/review/review.ts';
import type { ReviewRefusedError, ReviewServices } from '../../core/review/review.ts';
import { findMissingOption, parseOptions } from '../options.ts';
import { catchStops, reportArgumentProblem } from '../output.ts';

type ParsedValues = Map<string, string> | { problem: string };

const requiredRecordOptions = new Map([
  ['--report', 'review record needs --report <file>'],
  ['--base', 'review record needs --base <commit>'],
  ['--head', 'review record needs --head <commit>'],
  ['--from', 'review record needs --from <commit>'],
  ['--status', 'review record needs --status <complete|incomplete>'],
  ['--findings', 'review record needs --findings <json-file>'],
]);

const requiredVerdictsOptions = new Map([
  ['--report', 'review verdicts needs --report <file>'],
  ['--verdicts', 'review verdicts needs --verdicts <json-file>'],
]);

const parseRequiredOptions = (
  commandArguments: string[],
  required: Map<string, string>,
  command: string,
): ParsedValues => {
  const names = { values: [...required.keys()], flags: [] };
  const parsed = parseOptions(commandArguments, names, command);

  if ('problem' in parsed) {
    return parsed;
  }

  const [extraArgument] = parsed.positionals;

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for ${command}` };
  }

  const missingOption = findMissingOption(parsed.values, required);

  return missingOption === undefined ? parsed.values : { problem: missingOption };
};

const reportRefusals = Effect.fn('reportRefusals')(function* (
  error: ReviewRefusedError,
): Effect.fn.Return<number> {
  for (const { message } of error.refusals) {
    yield* Console.log(`Refused: ${message}`);
  }

  yield* Console.log(`Result: ${error.refusals[0].tag}`);

  return 2;
});

const reportRecorded = Console.log('Result: recorded').pipe(Effect.as(0));

const runRecordCommand = (
  recordArguments: string[],
  usage: string,
): Effect.Effect<number, never, ReviewServices> => {
  const values = parseRequiredOptions(recordArguments, requiredRecordOptions, 'review record');

  if ('problem' in values) {
    return reportArgumentProblem(values.problem, usage);
  }

  const status = values.get('--status') ?? '';

  if (!isReviewStatus(status)) {
    return reportArgumentProblem(
      `'${status}' is not a review status; use complete or incomplete`,
      usage,
    );
  }

  const record = Effect.gen(function* () {
    const findings = yield* readFindingsFile(values.get('--findings') ?? '');

    yield* recordReview({
      report: values.get('--report') ?? '',
      base: values.get('--base') ?? '',
      head: values.get('--head') ?? '',
      from: values.get('--from') ?? '',
      status,
      findings,
    });

    return yield* reportRecorded;
  });

  return record.pipe(
    Effect.catchTag('ReviewRefusedError', reportRefusals),
    catchStops('review record'),
  );
};

const runVerdictsCommand = (
  verdictsArguments: string[],
  usage: string,
): Effect.Effect<number, never, ReviewServices> => {
  const values = parseRequiredOptions(
    verdictsArguments,
    requiredVerdictsOptions,
    'review verdicts',
  );

  if ('problem' in values) {
    return reportArgumentProblem(values.problem, usage);
  }

  const record = Effect.gen(function* () {
    const verdicts = yield* readVerdictsFile(values.get('--verdicts') ?? '');

    yield* recordVerdicts({ report: values.get('--report') ?? '', verdicts });

    return yield* reportRecorded;
  });

  return record.pipe(
    Effect.catchTag('ReviewRefusedError', reportRefusals),
    catchStops('review verdicts'),
  );
};

export const runReviewCommand = (
  reviewArguments: string[],
  usage: string,
): Effect.Effect<number, never, ReviewServices> => {
  const [command, ...commandArguments] = reviewArguments;

  if (command === undefined) {
    return reportArgumentProblem('review needs a command: record or verdicts', usage);
  }

  if (command === 'record') {
    return runRecordCommand(commandArguments, usage);
  }

  if (command === 'verdicts') {
    return runVerdictsCommand(commandArguments, usage);
  }

  return reportArgumentProblem(`unknown review command '${command}'`, usage);
};
