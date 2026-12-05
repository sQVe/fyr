import { applyInstall, describePlan, planInstall } from '../core/install/install.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { findBranchPullRequest, readPullRequest } from '../core/pr/gh.ts';
import type { RunGh } from '../core/pr/gh.ts';
import { describeStatus } from '../core/pr/status.ts';

interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

type InstallMode = 'write' | 'dryRun' | 'check';

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check]',
  '       fyr pr status [<pr>]',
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
    const message = error instanceof Error ? error.message : String(error);

    output.stderr(`fyr: install stopped: ${message}\n`);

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

const rejectPrArguments = (problem: string, output: CliOutput): number => {
  output.stderr(`fyr: ${problem}\n${usage}`);

  return 2;
};

const runPrStatus = (givenNumber: number | undefined, output: CliOutput, runGh: RunGh): number => {
  try {
    const number = givenNumber ?? findBranchPullRequest(runGh);
    const facts = readPullRequest(number, runGh);
    const report = describeStatus(facts);

    output.stdout(report.text);

    return report.isReady ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    output.stderr(`fyr: pr status stopped: ${message}\n`);

    return 2;
  }
};

const pullRequestNumberPattern = /^[1-9]\d*$/u;

// GitHub's GraphQL `Int` is a signed 32-bit integer.
const largestPullRequestNumber = 2_147_483_647;

const parsePullRequestNumber = (text: string): number | undefined => {
  if (!pullRequestNumberPattern.test(text)) {
    return undefined;
  }

  const number = Number(text);

  return number <= largestPullRequestNumber ? number : undefined;
};

const runPrCommand = (prArguments: string[], output: CliOutput, runGh: RunGh): number => {
  const [command, number, extraArgument] = prArguments;

  if (command === undefined) {
    return rejectPrArguments('pr needs a command', output);
  }

  if (command !== 'status') {
    return rejectPrArguments(`unknown pr command '${command}'`, output);
  }

  if (extraArgument !== undefined) {
    return rejectPrArguments(`unexpected argument '${extraArgument}' for pr status`, output);
  }

  if (number === undefined) {
    return runPrStatus(undefined, output, runGh);
  }

  const parsedNumber = parsePullRequestNumber(number);

  if (parsedNumber === undefined) {
    return rejectPrArguments(`'${number}' is not a pull request number`, output);
  }

  return runPrStatus(parsedNumber, output, runGh);
};

export const runCli = (
  cliArguments: string[],
  output: CliOutput,
  paths: InstallPaths,
  runGh: RunGh,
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
    return runPrCommand(options, output, runGh);
  }

  output.stderr(`fyr: unknown command '${command}'\n${usage}`);

  return 2;
};
