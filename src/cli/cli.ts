import { applyInstall, describePlan, planInstall } from '../core/install/install.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { findBranchPullRequest, readPullRequest } from '../core/pr/gh.ts';
import type { RunGh } from '../core/pr/gh.ts';
import { describeStatus } from '../core/pr/status.ts';
import { waitForPullRequest } from '../core/pr/wait/wait.ts';
import type { WaitCondition, WaitEffects, WaitOutcome } from '../core/pr/wait/wait.ts';

interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

type InstallMode = 'write' | 'dryRun' | 'check';

type ParsedNumber = { number: number } | { problem: string };

type WaitRequest = { number: string | undefined; condition: WaitCondition } | { problem: string };

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check]',
  '       fyr pr status [<pr>]',
  '       fyr pr wait [<pr>] [--until ready|green|any-change]',
  '',
].join('\n');

const installModes = new Map<string, InstallMode>([
  ['--dry-run', 'dryRun'],
  ['--check', 'check'],
]);

const waitConditions = new Map<string, WaitCondition>([
  ['ready', 'ready'],
  ['green', 'green'],
  ['any-change', 'any-change'],
]);

const waitExitCodes: Record<WaitOutcome, number> = {
  met: 0,
  merged: 0,
  closed: 1,
  'needs-action': 1,
};

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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
    output.stderr(`fyr: pr status stopped: ${describeError(error)}\n`);

    return 2;
  }
};

const pullRequestNumberPattern = /^[1-9]\d*$/u;

// GitHub's GraphQL `Int` is a signed 32-bit integer.
const largestPullRequestNumber = 2_147_483_647;

const parsePullRequestNumber = (number: string): ParsedNumber => {
  if (!pullRequestNumberPattern.test(number)) {
    return { problem: `'${number}' is not a pull request number` };
  }

  const parsedNumber = Number(number);

  if (parsedNumber > largestPullRequestNumber) {
    const limit = String(largestPullRequestNumber);

    return { problem: `'${number}' is above the largest pull request number, ${limit}` };
  }

  return { number: parsedNumber };
};

const runPrStatusCommand = (statusArguments: string[], output: CliOutput, runGh: RunGh): number => {
  const [number, extraArgument] = statusArguments;

  if (extraArgument !== undefined) {
    return rejectPrArguments(`unexpected argument '${extraArgument}' for pr status`, output);
  }

  if (number === undefined) {
    return runPrStatus(undefined, output, runGh);
  }

  const parsed = parsePullRequestNumber(number);

  if ('problem' in parsed) {
    return rejectPrArguments(parsed.problem, output);
  }

  return runPrStatus(parsed.number, output, runGh);
};

const parseWaitArguments = (waitArguments: string[]): WaitRequest => {
  const untilIndex = waitArguments.indexOf('--until');
  const hasUntil = untilIndex !== -1;
  const conditionName = hasUntil ? waitArguments[untilIndex + 1] : 'ready';
  const others = hasUntil ? waitArguments.toSpliced(untilIndex, 2) : waitArguments;
  const [number, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

  if (conditionName === undefined) {
    return { problem: '--until needs a condition: ready, green or any-change' };
  }

  if (others.includes('--until')) {
    return { problem: '--until was given twice' };
  }

  const condition = waitConditions.get(conditionName);

  if (condition === undefined) {
    return { problem: `'${conditionName}' is not a condition; use ready, green or any-change` };
  }

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr wait` };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr wait` };
  }

  return { number, condition };
};

const runPrWait = (
  givenNumber: number | undefined,
  condition: WaitCondition,
  output: CliOutput,
  effects: WaitEffects,
): number => {
  try {
    const number = givenNumber ?? findBranchPullRequest(effects.runGh);

    const outcome = waitForPullRequest(number, condition, effects, {
      event: (line) => {
        output.stdout(`${line}\n`);
      },
      notice: (text) => {
        output.stderr(`fyr: ${text}\n`);
      },
    });

    return waitExitCodes[outcome];
  } catch (error) {
    output.stderr(`fyr: pr wait stopped: ${describeError(error)}\n`);

    return 2;
  }
};

const runPrWaitCommand = (
  waitArguments: string[],
  output: CliOutput,
  effects: WaitEffects,
): number => {
  const request = parseWaitArguments(waitArguments);

  if ('problem' in request) {
    return rejectPrArguments(request.problem, output);
  }

  if (request.number === undefined) {
    return runPrWait(undefined, request.condition, output, effects);
  }

  const parsed = parsePullRequestNumber(request.number);

  if ('problem' in parsed) {
    return rejectPrArguments(parsed.problem, output);
  }

  return runPrWait(parsed.number, request.condition, output, effects);
};

const runPrCommand = (prArguments: string[], output: CliOutput, effects: WaitEffects): number => {
  const [command, ...commandArguments] = prArguments;

  if (command === undefined) {
    return rejectPrArguments('pr needs a command', output);
  }

  if (command === 'status') {
    return runPrStatusCommand(commandArguments, output, effects.runGh);
  }

  if (command === 'wait') {
    return runPrWaitCommand(commandArguments, output, effects);
  }

  return rejectPrArguments(`unknown pr command '${command}'`, output);
};

export const runCli = (
  cliArguments: string[],
  output: CliOutput,
  paths: InstallPaths,
  effects: WaitEffects,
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
