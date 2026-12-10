import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../core/git.ts';
import type { InstallPaths } from '../core/install/install.ts';
import type { Lock } from '../core/lock.ts';
import type { Gh } from '../core/pr/gh/gh.ts';
import { grantCommands } from './grant/grant.ts';
import { installCommand } from './install.ts';
import { formatUsageLines, parseCommand } from './options.ts';
import type { Command } from './options.ts';
import { printLines, reportArgumentProblem } from './output.ts';
import { prCommands } from './pr/pr.ts';
import type { CliEffects } from './pr/pr.ts';
import { reviewCommands } from './review/review.ts';

type CliServices = Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom;

interface CliContext extends CliEffects {
  paths: InstallPaths;
  usage: string;
}

// The usage lists the commands in this order.
const commands: readonly Command<CliContext, CliServices>[] = [
  installCommand,
  ...grantCommands,
  ...reviewCommands,
  ...prCommands,
];

// The groups whose "needs a command" problem lists their commands. `pr` has too many to list.
const listedGroups = new Set(['grant', 'review']);

const listSubcommands = (group: string): string[] =>
  commands
    .map(({ spec }) => spec.name.split(' '))
    .flatMap(([first, second]) => (first === group && second !== undefined ? [second] : []));

const joinChoices = (choices: string[]): string => {
  const last = choices.at(-1) ?? '';
  const rest = choices.slice(0, -1);

  return rest.length === 0 ? last : `${rest.join(', ')} or ${last}`;
};

export const usage = [
  'Usage: fyr [--help]',
  ...commands.flatMap(({ spec }) => formatUsageLines(spec)),
  '',
].join('\n');

const isNamedBy = (
  { spec }: Command<CliContext, CliServices>,
  cliArguments: readonly string[],
): boolean => spec.name.split(' ').every((word, index) => cliArguments[index] === word);

const describeUnknownCommand = (name: string, subcommand: string | undefined): string => {
  const subcommands = [...new Set(listSubcommands(name))];

  if (subcommands.length === 0) {
    return `unknown command '${name}'`;
  }

  if (subcommand !== undefined) {
    return `unknown ${name} command '${subcommand}'`;
  }

  const list = listedGroups.has(name) ? `: ${joinChoices(subcommands)}` : '';

  return `${name} needs a command${list}`;
};

const runCommand = (
  command: Command<CliContext, CliServices>,
  cliArguments: readonly string[],
  context: CliContext,
): Effect.Effect<number, never, CliServices> => {
  const nameLength = command.spec.name.split(' ').length;
  const parsed = parseCommand(command.spec, cliArguments.slice(nameLength));
  const outcome = 'problem' in parsed ? parsed : command.run(parsed, context);

  if (!('problem' in outcome)) {
    return outcome;
  }

  const problem = command.redactProblem?.(outcome.problem) ?? outcome.problem;
  const report = reportArgumentProblem(problem, context.usage);

  return command.endProblem?.(report) ?? report;
};

export const runCli = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: CliEffects,
): Effect.Effect<number, never, CliServices> => {
  const [name, subcommand] = cliArguments;

  if (name === undefined || name === '--help') {
    return printLines(usage).pipe(Effect.as(0));
  }

  // The longest matching name wins, so `pr feedback publish` is not `pr feedback`.
  const command = commands
    .filter((candidate) => isNamedBy(candidate, cliArguments))
    .reduce<Command<CliContext, CliServices> | undefined>(
      (longest, candidate) =>
        longest === undefined || candidate.spec.name.length > longest.spec.name.length
          ? candidate
          : longest,
      undefined,
    );

  if (command === undefined) {
    return reportArgumentProblem(describeUnknownCommand(name, subcommand), usage);
  }

  return runCommand(command, cliArguments, { ...effects, paths, usage });
};
