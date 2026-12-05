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

// What `fyr pr wait` was asked for. Without a number it waits for the pull request of the branch
// that is checked out.
interface WaitArguments {
  number: number | undefined;
  condition: WaitCondition;
  timeoutMinutes: number | undefined;
}

type TakenOption =
  | { isGiven: false; others: string[] }
  | { isGiven: true; value: string | undefined; others: string[] };

type ParsedCondition = { condition: WaitCondition } | { problem: string };

type ParsedTimeout = { timeoutMinutes: number | undefined } | { problem: string };

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check]',
  '       fyr pr status [<pr>]',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes>]',
  '         exits 3 when the timeout passes first',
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
  'timed-out': 3,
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

// Takes the first `name` and the argument after it out of `waitArguments`.
const takeOption = (waitArguments: string[], name: string): TakenOption => {
  const index = waitArguments.indexOf(name);

  if (index === -1) {
    return { isGiven: false, others: waitArguments };
  }

  return {
    isGiven: true,
    value: waitArguments[index + 1],
    others: waitArguments.toSpliced(index, 2),
  };
};

const parseCondition = (until: TakenOption): ParsedCondition => {
  if (!until.isGiven) {
    return { condition: 'ready' };
  }

  if (until.value === undefined) {
    return { problem: '--until needs a condition: ready, green or any-change' };
  }

  if (until.others.includes('--until')) {
    return { problem: '--until was given twice' };
  }

  const condition = waitConditions.get(until.value);

  if (condition === undefined) {
    return { problem: `'${until.value}' is not a condition; use ready, green or any-change` };
  }

  return { condition };
};

const wholeNumberPattern = /^-?\d+$/u;

const parseTimeout = (timeout: TakenOption): ParsedTimeout => {
  if (!timeout.isGiven) {
    return { timeoutMinutes: undefined };
  }

  if (timeout.value === undefined) {
    return { problem: '--timeout needs a number of minutes' };
  }

  if (timeout.others.includes('--timeout')) {
    return { problem: '--timeout was given twice' };
  }

  if (!wholeNumberPattern.test(timeout.value)) {
    return { problem: `'${timeout.value}' is not a whole number of minutes` };
  }

  const timeoutMinutes = Number(timeout.value);

  if (timeoutMinutes < 1) {
    return { problem: `'${timeout.value}' is below the smallest timeout, 1 minute` };
  }

  return { timeoutMinutes };
};

const parseWaitArguments = (waitArguments: string[]): WaitArguments | { problem: string } => {
  const until = takeOption(waitArguments, '--until');
  const parsedCondition = parseCondition(until);

  if ('problem' in parsedCondition) {
    return parsedCondition;
  }

  const timeout = takeOption(until.others, '--timeout');
  const parsedTimeout = parseTimeout(timeout);

  if ('problem' in parsedTimeout) {
    return parsedTimeout;
  }

  const [number, extraArgument] = timeout.others;
  const unknownOption = timeout.others.find((argument) => argument.startsWith('-'));

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr wait` };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr wait` };
  }

  const parsedNumber = number === undefined ? { number } : parsePullRequestNumber(number);

  if ('problem' in parsedNumber) {
    return parsedNumber;
  }

  return {
    number: parsedNumber.number,
    condition: parsedCondition.condition,
    timeoutMinutes: parsedTimeout.timeoutMinutes,
  };
};

const runPrWait = (wanted: WaitArguments, output: CliOutput, effects: WaitEffects): number => {
  try {
    const number = wanted.number ?? findBranchPullRequest(effects.runGh);
    const request = { ...wanted, number };

    const outcome = waitForPullRequest(request, effects, {
      line: (line) => {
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
  const wanted = parseWaitArguments(waitArguments);

  return 'problem' in wanted
    ? rejectPrArguments(wanted.problem, output)
    : runPrWait(wanted, output, effects);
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
