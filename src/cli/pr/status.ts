import { Console, Effect } from 'effect';

import { findBranchPullRequest, readPullRequest } from '../../core/pr/gh/gh.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { describeStatus } from '../../core/pr/status.ts';
import type { Command } from '../options.ts';
import { findPullRequestNumberProblem } from './number.ts';
import { catchPrStops } from './stop.ts';

const runPrStatus: (givenNumber: number | undefined) => Effect.Effect<number, never, Gh> =
  Effect.fn('runPrStatus')(function* (givenNumber: number | undefined) {
    const number = givenNumber ?? (yield* findBranchPullRequest);
    const facts = yield* readPullRequest(number);
    const report = describeStatus(facts);

    yield* Console.log(report.text);

    return report.isReady ? 0 : 1;
  }, catchPrStops('status'));

export const prStatusCommand: Command<unknown, Gh> = {
  spec: {
    name: 'pr status',
    positionals: [{ name: '<pr>', check: findPullRequestNumberProblem }],
  },
  run: ({ positionals: [text] }) => {
    const number = text === undefined ? undefined : Number(text);

    return runPrStatus(number);
  },
};
