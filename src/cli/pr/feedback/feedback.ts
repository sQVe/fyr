import { Console, Effect } from 'effect';
import type { FileSystem } from 'effect';

import { readFeedback } from '../../../core/pr/feedback/feedback.ts';
import type { Gh } from '../../../core/pr/gh/gh.ts';
import type { Command } from '../../options.ts';
import { findPullRequestNumberProblem } from '../number.ts';
import type { CliEffects } from '../pr.ts';
import { catchPrStops } from '../stop.ts';

const runPrFeedback: (
  number: number,
  temporaryFolder: string,
) => Effect.Effect<number, never, Gh | FileSystem.FileSystem> = Effect.fn('runPrFeedback')(
  function* (number: number, temporaryFolder: string) {
    const document = yield* readFeedback(number, temporaryFolder);

    yield* Console.log(JSON.stringify(document, null, 2));

    return 0;
  },
  catchPrStops('feedback'),
);

export const prFeedbackCommand: Command<
  Pick<CliEffects, 'temporaryFolder'>,
  Gh | FileSystem.FileSystem
> = {
  spec: {
    name: 'pr feedback',
    positionals: [
      {
        name: '<pr>',
        missing: 'pr feedback needs a pull request number',
        check: findPullRequestNumberProblem,
      },
    ],
    // The document is the only output for now, so `--json` is required and a later output can
    // become the default.
    options: [{ name: '--json', missing: 'pr feedback needs --json' }],
  },
  run: ({ positionals: [number] }, { temporaryFolder }) =>
    runPrFeedback(Number(number), temporaryFolder),
};
