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

// One use of an option that takes a value. The value is missing when the option comes last or
// another option follows it.
interface GivenOption {
  value: string | undefined;
}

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

const waitOptionNames: ReadonlySet<string> = new Set(['--until', '--timeout']);

// The value of an option is the word right after it, unless that word is an option too.
const isValueAt = (waitArguments: string[], index: number): boolean => {
  const word = waitArguments[index];
  const wordBefore = waitArguments[index - 1] ?? '';
  const followsOption = waitOptionNames.has(wordBefore);

  return word !== undefined && followsOption && !word.startsWith('--');
};

const findOption = (waitArguments: string[], name: string): GivenOption[] =>
  waitArguments.flatMap((word, index) => {
    const value = isValueAt(waitArguments, index + 1) ? waitArguments[index + 1] : undefined;

    return word === name ? [{ value }] : [];
  });

// The words that are neither an option that takes a value nor such a value.
const listOtherArguments = (waitArguments: string[]): string[] =>
  waitArguments.filter(
    (word, index) => !waitOptionNames.has(word) && !isValueAt(waitArguments, index),
  );

const parseCondition = (given: GivenOption[]): ParsedCondition => {
  const [until, repeat] = given;

  if (until === undefined) {
    return { condition: 'ready' };
  }

  if (until.value === undefined) {
    return { problem: '--until needs a condition: ready, green or any-change' };
  }

  if (repeat !== undefined) {
    return { problem: '--until was given twice' };
  }

  const condition = waitConditions.get(until.value);

  if (condition === undefined) {
    return { problem: `'${until.value}' is not a condition; use ready, green or any-change` };
  }

  return { condition };
};

const wholeNumberPattern = /^-?\d+$/u;

const parseTimeout = (given: GivenOption[]): ParsedTimeout => {
  const [timeout, repeat] = given;

  if (timeout === undefined) {
    return { timeoutMinutes: undefined };
  }

  if (timeout.value === undefined) {
    return { problem: '--timeout needs a number of minutes' };
  }

  if (repeat !== undefined) {
    return { problem: '--timeout was given twice' };
  }

  if (!wholeNumberPattern.test(timeout.value)) {
    return { problem: `'${timeout.value}' is not a whole number of minutes` };
  }

  const timeoutMinutes = Number(timeout.value);

  if (timeoutMinutes < 1) {
    return { problem: `'${timeout.value}' is below the smallest timeout, 1 minute` };
  }

  if (!Number.isSafeInteger(timeoutMinutes)) {
    const limit = String(Number.MAX_SAFE_INTEGER);

    return { problem: `'${timeout.value}' is above the largest timeout, ${limit} minutes` };
  }

  return { timeoutMinutes };
};

const parseWaitArguments = (waitArguments: string[]): WaitArguments | { problem: string } => {
  const untilOptions = findOption(waitArguments, '--until');
  const parsedCondition = parseCondition(untilOptions);

  if ('problem' in parsedCondition) {
    return parsedCondition;
  }

  const timeoutOptions = findOption(waitArguments, '--timeout');
  const parsedTimeout = parseTimeout(timeoutOptions);

  if ('problem' in parsedTimeout) {
    return parsedTimeout;
  }

  const others = listOtherArguments(waitArguments);
  const [number, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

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
