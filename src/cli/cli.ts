import { applyInstall, describePlan, planInstall } from '../core/install/install.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { runPrFeedbackCommand } from './cliPrFeedback/cliPrFeedback.ts';
import { runPrRebasedCommand } from './cliPrRebased.ts';
import { runPrStackCommand } from './cliPrStack.ts';
import { runPrStatusCommand } from './cliPrStatus.ts';
import { runPrWaitCommand } from './cliPrWait.ts';
import { describeError, rejectPrArguments } from './cliShared.ts';
import type { CliEffects, CliOutput } from './cliShared.ts';

type InstallMode = 'write' | 'dryRun' | 'check';

export const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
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

  if (plan.actions.length === 0) {
    output.stdout('Nothing to change.\n');

    return 0;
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
  output.stderr(`fyr: unknown option '${option}' for install\n${usage}`);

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

const runPrCommand = (prArguments: string[], output: CliOutput, effects: CliEffects): number => {
  const [command, ...commandArguments] = prArguments;
  const rejectArguments = (problem: string): number => rejectPrArguments(problem, output, usage);

  if (command === undefined) {
    return rejectArguments('pr needs a command');
  }

  if (command === 'status') {
    return runPrStatusCommand(commandArguments, output, effects.runGh, rejectArguments);
  }

  if (command === 'stack') {
    return runPrStackCommand(commandArguments, output, effects, rejectArguments);
  }

  if (command === 'rebased') {
    return runPrRebasedCommand(commandArguments, output, effects.runGit, rejectArguments);
  }

  if (command === 'feedback') {
    return runPrFeedbackCommand(commandArguments, output, effects, rejectArguments);
  }

  if (command === 'wait') {
    return runPrWaitCommand(commandArguments, output, effects, rejectArguments);
  }

  return rejectArguments(`unknown pr command '${command}'`);
};

export const runCli = (
  cliArguments: string[],
  output: CliOutput,
  paths: InstallPaths,
  effects: CliEffects,
): number => {
  const [command, ...options] = cliArguments;

  if (command === undefined || command === '--help') {
    output.stdout(usage);

    return 0;
  }

  if (command === 'install') {
    return runInstallCommand(options, output, paths);
  }

  if (command === 'pr') {
    return runPrCommand(options, output, effects);
  }

  output.stderr(`fyr: unknown command '${command}'\n${usage}`);

  return 2;
};
