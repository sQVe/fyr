import type { Effect, FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../../core/git.ts';
import type { Lock } from '../../core/lock.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { parseCommand } from '../options.ts';
import type { Command } from '../options.ts';
import { reportArgumentProblem } from '../output.ts';
import { prFeedbackCommand } from './feedback/feedback.ts';
import { prFeedbackPublishCommand } from './feedback/publish.ts';
import { prMergeCommand } from './merge.ts';
import { prParentCommand } from './parent.ts';
import { prRebasedCommand } from './rebased.ts';
import { prRestackCommand } from './restack.ts';
import { prStackCommand, prStackOnlyCommand } from './stack.ts';
import { prStatusCommand } from './status.ts';
import { prWaitCommand } from './wait.ts';

export interface CliEffects {
  ghRepository: string | undefined;
  // The folder in which each `pr feedback` read makes a new folder for its full logs.
  temporaryFolder: string;
}

type PrServices = Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom;

const prCommands: readonly Command<CliEffects, PrServices>[] = [
  prStatusCommand,
  prStackCommand,
  prStackOnlyCommand,
  prParentCommand,
  prRebasedCommand,
  prRestackCommand,
  prFeedbackCommand,
  prFeedbackPublishCommand,
  prWaitCommand,
  prMergeCommand,
];

const isNamedBy = ({ spec }: Command<CliEffects, PrServices>, words: readonly string[]): boolean =>
  spec.name.split(' ').every((word, index) => words[index] === word);

export const runPrCommand = (
  prArguments: string[],
  effects: CliEffects,
  usage: string,
): Effect.Effect<number, never, PrServices> => {
  const words = ['pr', ...prArguments];

  // The longest name wins, so `pr feedback publish` is not `pr feedback` of a pull request.
  const command = prCommands.findLast((candidate) => isNamedBy(candidate, words));

  if (command === undefined) {
    const [name] = prArguments;
    const problem = name === undefined ? 'pr needs a command' : `unknown pr command '${name}'`;

    return reportArgumentProblem(problem, usage);
  }

  const parsed = parseCommand(command.spec, words.slice(command.spec.name.split(' ').length));
  const outcome = 'problem' in parsed ? parsed : command.run(parsed, effects);

  if (!('problem' in outcome)) {
    return outcome;
  }

  const report = reportArgumentProblem(outcome.problem, usage);

  return command.endProblem?.(report) ?? report;
};
