import { Console, Effect } from 'effect';

import {
  isReviewStatus,
  quote,
  readFindingsFile,
  readVerdictsFile,
  recordReview,
  recordVerdicts,
} from '../../core/review/review.ts';
import type { ReviewRefusedError, ReviewServices } from '../../core/review/review.ts';
import { parseRequiredOptions } from '../options.ts';
import { catchStops, reportArgumentProblem } from '../output.ts';

const requiredRecordOptions = {
  '--report': 'review record needs --report <file>',
  '--base': 'review record needs --base <commit>',
  '--head': 'review record needs --head <commit>',
  '--from': 'review record needs --from <commit>',
  '--status': 'review record needs --status <complete|incomplete>',
  '--findings': 'review record needs --findings <json-file>',
};

const commitOptions = ['--base', '--head', '--from'] as const;

const requiredVerdictsOptions = {
  '--report': 'review verdicts needs --report <file>',
  '--verdicts': 'review verdicts needs --verdicts <json-file>',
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
  const parsed = parseRequiredOptions(recordArguments, requiredRecordOptions, 'review record');

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem, usage);
  }

  const { values } = parsed;

  // git takes a commit name as an argument, which cannot hold a NUL.
  const nulOption = commitOptions.find((option) => values[option].includes('\u0000'));

  if (nulOption !== undefined) {
    return reportArgumentProblem(
      `${nulOption} holds a NUL character, which no commit name holds`,
      usage,
    );
  }

  const status = values['--status'];

  if (!isReviewStatus(status)) {
    return reportArgumentProblem(
      `${quote(status)} is not a review status; use complete or incomplete`,
      usage,
    );
  }

  const record = Effect.gen(function* () {
    const findings = yield* readFindingsFile(values['--findings']);

    yield* recordReview({
      report: values['--report'],
      base: values['--base'],
      head: values['--head'],
      from: values['--from'],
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
  const parsed = parseRequiredOptions(
    verdictsArguments,
    requiredVerdictsOptions,
    'review verdicts',
  );

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem, usage);
  }

  const { values } = parsed;

  const record = Effect.gen(function* () {
    const verdicts = yield* readVerdictsFile(values['--verdicts']);

    yield* recordVerdicts({ report: values['--report'], verdicts });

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
