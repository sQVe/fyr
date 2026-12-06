import { exitedWithStatusOne, readCurrentBranch } from '../core/git.ts';
import type { RunGit } from '../core/git.ts';
import { applyInstall, describePlan, planInstall } from '../core/install/install.ts';
import type { InstallPaths } from '../core/install/install.ts';
import { readFeedback } from '../core/pr/feedback/feedback.ts';
import type { FeedbackEffects } from '../core/pr/feedback/feedback.ts';
import { findBranchPullRequest, readPullRequest } from '../core/pr/gh/gh.ts';
import type { RunGh } from '../core/pr/gh/gh.ts';
import { compareRebase, describeRebase } from '../core/pr/restack.ts';
import { describeStack, planStack } from '../core/pr/stack.ts';
import type { StackInput, StackPlan } from '../core/pr/stack.ts';
import { readOpenPullRequests, readPullRequestSummary } from '../core/pr/stack/stackReads.ts';
import { describeStatus } from '../core/pr/status.ts';
import { waitForPullRequest } from '../core/pr/wait/wait.ts';
import type { WaitCondition, WaitEffects, WaitOutcome, WaitRequest } from '../core/pr/wait/wait.ts';

interface CliEffects extends WaitEffects {
  runGit: RunGit;
  ghRepository: string | undefined;
  // Makes a new folder for the full logs of one `pr feedback` read and returns its path.
  makeLogFolder: () => string;
}

interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

type InstallMode = 'write' | 'dryRun' | 'check';

type ParsedNumber = { number: number } | { problem: string };

interface GivenOption {
  value: string | undefined;
}

type ParsedCondition = { condition: WaitCondition } | { problem: string };

type ResolvedCommits = { commits: string[] } | { problem: string };

type ParsedTimeout = { timeoutMinutes: number | undefined } | { problem: string };

const rebasedCommitCount = 4;

export const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr feedback <pr> --json',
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

const readStackInput = (numbers: number[], isOnly: boolean, effects: CliEffects): StackInput => {
  const given = numbers.map((number) => readPullRequestSummary(number, effects.runGh));

  if (isOnly) {
    return { given, repository: undefined };
  }

  const currentBranch = readCurrentBranch(effects.runGit);

  if (currentBranch === undefined) {
    return { given, repository: undefined };
  }

  const openPullRequests = readOpenPullRequests(effects.runGh);

  return { given, repository: { ...openPullRequests, currentBranch } };
};

const findStackExitCode = (plan: StackPlan): number => {
  if (plan.problems.length > 0) {
    return 2;
  }

  const hasOpenLine = plan.lines.some((line) => line.pullRequest.state === 'open');

  return hasOpenLine ? 0 : 1;
};

const runPrStack = (
  numbers: number[],
  isOnly: boolean,
  output: CliOutput,
  effects: CliEffects,
): number => {
  try {
    const plan = planStack(readStackInput(numbers, isOnly, effects));

    output.stdout(describeStack(plan));

    for (const problem of plan.problems) {
      output.stderr(`fyr: pr stack: ${problem}\n`);
    }

    return findStackExitCode(plan);
  } catch (error) {
    output.stderr(`fyr: pr stack stopped: ${describeError(error)}\n`);

    return 2;
  }
};

const runPrStackCommand = (
  stackArguments: string[],
  output: CliOutput,
  effects: CliEffects,
): number => {
  const isOnly = stackArguments[0] === '--only';
  const numberTexts = isOnly ? stackArguments.slice(1) : stackArguments;

  if (isOnly && numberTexts.length === 0) {
    return rejectPrArguments('pr stack --only needs a pull request number', output);
  }

  const isRepositoryOverridden = effects.ghRepository !== undefined && effects.ghRepository !== '';

  if (!isOnly && isRepositoryOverridden) {
    output.stderr('fyr: pr stack needs --only when GH_REPO names the repository\n');

    return 2;
  }

  const numbers: number[] = [];

  for (const text of numberTexts) {
    const parsed = parsePullRequestNumber(text);

    if ('problem' in parsed) {
      return rejectPrArguments(parsed.problem, output);
    }

    numbers.push(parsed.number);
  }

  return runPrStack(numbers, isOnly, output, effects);
};

const waitOptionNames: ReadonlySet<string | undefined> = new Set(['--until', '--timeout']);

const isValueAt = (waitArguments: string[], index: number): boolean => {
  const word = waitArguments[index];
  const followsOption = waitOptionNames.has(waitArguments[index - 1]);

  return word !== undefined && followsOption && !word.startsWith('--');
};

const findOption = (waitArguments: string[], name: string): GivenOption[] =>
  waitArguments.flatMap((word, index) => {
    const value = isValueAt(waitArguments, index + 1) ? waitArguments[index + 1] : undefined;

    return word === name ? [{ value }] : [];
  });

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

const parseWaitArguments = (waitArguments: string[]): WaitRequest | { problem: string } => {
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

const runPrWait = (request: WaitRequest, output: CliOutput, effects: WaitEffects): number => {
  try {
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
  const request = parseWaitArguments(waitArguments);

  return 'problem' in request
    ? rejectPrArguments(request.problem, output)
    : runPrWait(request, output, effects);
};

const commitIdPattern = /^[0-9a-f]+$/v;

const readRevision = (name: string, runGit: RunGit): string | undefined => {
  try {
    return runGit(['rev-parse', '--verify', '--quiet', '--end-of-options', name]).trim();
  } catch (error) {
    if (exitedWithStatusOne(error)) {
      return undefined;
    }

    throw error;
  }
};

// `--verify` also accepts a revision such as `^<commit>` and prints it with its `^`, so only a bare
// object ID passes on. `^{}` peels a tag, and peels nothing else.
const resolveCommit = (name: string, runGit: RunGit): string | undefined => {
  const objectId = readRevision(name, runGit);

  if (objectId === undefined || !commitIdPattern.test(objectId)) {
    return undefined;
  }

  const peeled = runGit(['rev-parse', '--verify', '--end-of-options', `${objectId}^{}`]);
  const commit = peeled.trim();
  const objectType = runGit(['cat-file', '-t', commit]).trim();

  return objectType === 'commit' ? commit : undefined;
};

const resolveCommits = (names: string[], runGit: RunGit): ResolvedCommits => {
  const commits: string[] = [];

  for (const name of names) {
    const commit = resolveCommit(name, runGit);

    if (commit === undefined) {
      return { problem: `'${name}' is not a commit` };
    }

    commits.push(commit);
  }

  return { commits };
};

const runPrRebased = (commits: string[], output: CliOutput, runGit: RunGit): number => {
  const [oldBase = '', oldHead = '', newBase = '', newHead = ''] = commits;

  try {
    const comparison = compareRebase({ oldBase, oldHead, newBase, newHead }, runGit);

    output.stdout(describeRebase(comparison));

    return comparison.isBaseOnly ? 0 : 1;
  } catch (error) {
    output.stderr(`fyr: pr rebased stopped: ${describeError(error)}\n`);

    return 2;
  }
};

const runPrRebasedCommand = (
  rebasedArguments: string[],
  output: CliOutput,
  runGit: RunGit,
): number => {
  if (rebasedArguments.length !== rebasedCommitCount) {
    return rejectPrArguments('pr rebased needs four commits', output);
  }

  let resolved: ResolvedCommits;

  try {
    resolved = resolveCommits(rebasedArguments, runGit);
  } catch (error) {
    output.stderr(`fyr: pr rebased stopped: ${describeError(error)}\n`);

    return 2;
  }

  if ('problem' in resolved) {
    output.stderr(`fyr: pr rebased: ${resolved.problem}\n`);

    return 2;
  }

  return runPrRebased(resolved.commits, output, runGit);
};

const runPrFeedback = (number: number, output: CliOutput, effects: FeedbackEffects): number => {
  try {
    const document = readFeedback(number, effects);

    output.stdout(`${JSON.stringify(document, null, 2)}\n`);

    return 0;
  } catch (error) {
    output.stderr(`fyr: pr feedback stopped: ${describeError(error)}\n`);

    return 2;
  }
};

// The document is the only output for now, so `--json` is required and a later output can become
// the default.
const parseFeedbackArguments = (feedbackArguments: string[]): ParsedNumber => {
  const others = feedbackArguments.filter((argument) => argument !== '--json');
  const [number, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr feedback` };
  }

  if (number === undefined) {
    return { problem: 'pr feedback needs a pull request number' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr feedback` };
  }

  if (!feedbackArguments.includes('--json')) {
    return { problem: 'pr feedback needs --json' };
  }

  return parsePullRequestNumber(number);
};

const runPrFeedbackCommand = (
  feedbackArguments: string[],
  output: CliOutput,
  effects: CliEffects,
): number => {
  const parsed = parseFeedbackArguments(feedbackArguments);

  if ('problem' in parsed) {
    return rejectPrArguments(parsed.problem, output);
  }

  return runPrFeedback(parsed.number, output, {
    runGh: effects.runGh,
    makeLogFolder: effects.makeLogFolder,
    writeFile: (path, text) => {
      effects.files.writeFileSync(path, text);
    },
  });
};

const runPrCommand = (prArguments: string[], output: CliOutput, effects: CliEffects): number => {
  const [command, ...commandArguments] = prArguments;

  if (command === undefined) {
    return rejectPrArguments('pr needs a command', output);
  }

  if (command === 'status') {
    return runPrStatusCommand(commandArguments, output, effects.runGh);
  }

  if (command === 'stack') {
    return runPrStackCommand(commandArguments, output, effects);
  }

  if (command === 'rebased') {
    return runPrRebasedCommand(commandArguments, output, effects.runGit);
  }

  if (command === 'feedback') {
    return runPrFeedbackCommand(commandArguments, output, effects);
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
