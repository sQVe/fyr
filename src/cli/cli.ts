import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../core/git.ts';
import {
  applyInstall,
  describePlan,
  listPackageProblems,
  planInstall,
} from '../core/install/install.ts';
import type { InstallPaths } from '../core/install/install.ts';
import type { Lock } from '../core/lock.ts';
import type { Gh } from '../core/pr/gh/gh.ts';
import { runGrantCommand } from './grant/grant.ts';
import { describeArgumentProblem, describeError } from './output.ts';
import type { CliOutput } from './output.ts';
import { runPrCommand } from './pr/pr.ts';
import type { CliEffects } from './pr/pr.ts';

type InstallMode = 'write' | 'dryRun' | 'check';

export const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr grant start <full-stop|full-send> --branch <branch> --task <text> --words <text>',
  '         --source <owner|schedule> (--dry-run | --sha256 <digest>)',
  '       fyr grant show [--branch <branch>] [--json]',
  '       fyr grant end --branch <branch> --token <token>',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]',
  '         exits 4 when stack work cannot run',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr feedback <pr> --json',
  '       fyr pr feedback publish <plan> (--dry-run | --sha256 <digest>)',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes>]',
  '         exits 3 when the timeout passes first',
  '',
].join('\n');

const installModes = new Map<string, InstallMode>([
  ['--dry-run', 'dryRun'],
  ['--check', 'check'],
]);

const runInstallSteps = (mode: InstallMode, output: CliOutput, paths: InstallPaths): number => {
  const plan = planInstall(paths);

  output.stdout(`Source: ${paths.source}\n${describePlan(plan, paths.home)}`);

  if (plan.conflicts.length > 0) {
    output.stderr('fyr: install wrote nothing; move or remove each conflict, then run it again\n');

    return 1;
  }

  const packageProblems = mode === 'check' ? listPackageProblems(paths.source) : [];

  for (const problem of packageProblems) {
    output.stderr(`fyr: ${problem}; run \`pnpm install\` in ${paths.source}\n`);
  }

  if (plan.actions.length === 0) {
    output.stdout('Nothing to change.\n');

    return packageProblems.length === 0 ? 0 : 1;
  }

  if (mode === 'check') {
    output.stderr('fyr: the install is out of date; run `fyr install`\n');

    return 1;
  }

  if (mode === 'dryRun') {
    output.stdout('Dry run: wrote nothing.\n');

    return 0;
  }

  applyInstall(plan);
  output.stdout(`Made ${plan.actions.length} changes.\n`);

  return 0;
};

const runInstall = (mode: InstallMode, output: CliOutput, paths: InstallPaths): number => {
  try {
    return runInstallSteps(mode, output, paths);
  } catch (error) {
    output.stderr(`fyr: install stopped: ${describeError(error)}\n`);

    return 1;
  }
};

const rejectOption = (option: string, output: CliOutput): number => {
  output.stderr(describeArgumentProblem(`unknown option '${option}' for install`, usage));

  return 2;
};

const runInstallCommand = (options: string[], output: CliOutput, paths: InstallPaths): number => {
  const [option, extraOption] = options;

  if (extraOption !== undefined) {
    return rejectOption(extraOption, output);
  }

  if (option === undefined) {
    return runInstall('write', output, paths);
  }

  if (option === '--help') {
    output.stdout(usage);

    return 0;
  }

  const mode = installModes.get(option);

  if (mode === undefined) {
    return rejectOption(option, output);
  }

  return runInstall(mode, output, paths);
};

export const runCli = (
  cliArguments: string[],
  output: CliOutput,
  paths: InstallPaths,
  effects: CliEffects,
): Effect.Effect<
  number,
  never,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> => {
  const [command, ...options] = cliArguments;

  if (command === 'pr') {
    return runPrCommand(options, output, effects, usage);
  }

  if (command === 'grant') {
    return runGrantCommand(options, usage);
  }

  return Effect.sync(() => {
    if (command === undefined || command === '--help') {
      output.stdout(usage);

      return 0;
    }

    if (command === 'install') {
      return runInstallCommand(options, output, paths);
    }

    output.stderr(describeArgumentProblem(`unknown command '${command}'`, usage));

    return 2;
  });
};
