import { Console, Effect } from 'effect';

import {
  isReviewStatus,
  quote,
  readFindingsFile,
  readReviewStatus,
  readVerdictsFile,
  recordReview,
  recordVerdicts,
} from '../../core/review/review.ts';
import type { ReviewRefusedError, ReviewServices } from '../../core/review/review.ts';
import { readRequired, requireText } from '../options.ts';
import type { Command } from '../options.ts';
import { catchStops } from '../output.ts';

const commitOptions = ['--base', '--head', '--from'];

// git takes a commit name as an argument, which cannot hold a NUL.
const findNulProblem = (values: ReadonlyMap<string, string>): string | undefined => {
  const nulOption = commitOptions.find((option) => (values.get(option) ?? '').includes('\u0000'));

  return nulOption === undefined
    ? undefined
    : `${nulOption} holds a NUL character, which no commit name holds`;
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

const reviewRecordCommand: Command<unknown, ReviewServices> = {
  spec: {
    name: 'review record',
    options: [
      requireText('--report', '<file>', 'review record needs --report <file>'),
      requireText('--base', '<commit>', 'review record needs --base <commit>'),
      requireText('--head', '<commit>', 'review record needs --head <commit>'),
      requireText('--from', '<commit>', 'review record needs --from <commit>'),
      { name: '--previous', value: '<file>' },
      requireText(
        '--status',
        '<complete|incomplete>',
        'review record needs --status <complete|incomplete>',
      ),
      requireText(
        '--independence',
        '<kept|lost>',
        'review record needs --independence <kept|lost>',
      ),
      requireText('--findings', '<json-file>', 'review record needs --findings <json-file>'),
    ],
  },
  run: ({ values }) => {
    const read = (option: string): string => readRequired(values.get(option), option);

    const nulProblem = findNulProblem(values);

    if (nulProblem !== undefined) {
      return { problem: nulProblem };
    }

    const status = read('--status');

    if (!isReviewStatus(status)) {
      return { problem: `${quote(status)} is not a review status; use complete or incomplete` };
    }

    const independence = read('--independence');

    if (independence !== 'kept' && independence !== 'lost') {
      return { problem: `${quote(independence)} is not an independence; use kept or lost` };
    }

    const record = Effect.gen(function* () {
      const findings = yield* readFindingsFile(read('--findings'));

      const previous = values.get('--previous');

      yield* recordReview({
        report: read('--report'),
        base: read('--base'),
        head: read('--head'),
        from: read('--from'),
        ...(previous === undefined ? {} : { previous }),
        status,
        independent: independence === 'kept',
        findings,
      });

      return yield* reportRecorded;
    });

    return record.pipe(
      Effect.catchTag('ReviewRefusedError', reportRefusals),
      catchStops('review record'),
    );
  },
};

const reviewVerdictsCommand: Command<unknown, ReviewServices> = {
  spec: {
    name: 'review verdicts',
    options: [
      requireText('--report', '<file>', 'review verdicts needs --report <file>'),
      requireText('--verdicts', '<json-file>', 'review verdicts needs --verdicts <json-file>'),
    ],
  },
  run: ({ values }) => {
    const record = Effect.gen(function* () {
      const verdicts = yield* readVerdictsFile(
        readRequired(values.get('--verdicts'), '--verdicts'),
      );

      yield* recordVerdicts({ report: readRequired(values.get('--report'), '--report'), verdicts });

      return yield* reportRecorded;
    });

    return record.pipe(
      Effect.catchTag('ReviewRefusedError', reportRefusals),
      catchStops('review verdicts'),
    );
  },
};

const reviewStatusCommand: Command<unknown, ReviewServices> = {
  spec: {
    name: 'review status',
    options: [
      requireText('--base', '<commit>', 'review status needs --base <commit>'),
      requireText('--head', '<commit>', 'review status needs --head <commit>'),
    ],
    notes: ['exits 1 when the head needs a review round or a finding is not settled'],
  },
  run: ({ values }) => {
    const nulProblem = findNulProblem(values);

    if (nulProblem !== undefined) {
      return { problem: nulProblem };
    }

    const status = Effect.gen(function* () {
      const refusal = yield* readReviewStatus({
        base: readRequired(values.get('--base'), '--base'),
        head: readRequired(values.get('--head'), '--head'),
      });

      if (refusal === undefined) {
        yield* Console.log('Result: settled');

        return 0;
      }

      yield* Console.log(`Refused: ${refusal.message}`);
      yield* Console.log(`Result: ${refusal.tag}`);

      return 1;
    });

    return status.pipe(
      Effect.catchTag('ReviewRefusedError', reportRefusals),
      catchStops('review status'),
    );
  },
};

export const reviewCommands: readonly Command<unknown, ReviewServices>[] = [
  reviewRecordCommand,
  reviewVerdictsCommand,
  reviewStatusCommand,
];
