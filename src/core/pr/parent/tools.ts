import { hasGhExitStatus } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';

// 0.3.0 pushes atomically and stops replaying commits of a merged parent.
const minimumVersion = '0.3.0'.split('.').map(Number);

const installStep = 'run `gh extension install --force github/gh-stack`';

const versionPattern = /^gh stack version (\d+)\.(\d+)\.(\d+)$/u;

const isBelowMinimum = (version: number[]): boolean => {
  for (const [index, minimum] of minimumVersion.entries()) {
    const part = version[index] ?? 0;

    if (part !== minimum) {
      return part < minimum;
    }
  }

  return false;
};

// gh prints this when no extension adds the `stack` command.
const missingCommandPattern = /unknown command "stack"/u;

// gh-stack answers 404 when the repository has stacked pull requests turned off.
const notFoundPattern = /\(HTTP 404\)/u;

// Only a refusal that `pattern` matches is an answer. Any other error is a failed call.
const runRefusable = (
  ghArguments: string[],
  pattern: RegExp,
  failure: string,
  runGh: RunGh,
): { output: string } | { refusal: string } => {
  try {
    return { output: runGh(ghArguments) };
  } catch (error) {
    if (hasGhExitStatus(error) && pattern.test(error.message)) {
      return { refusal: error.message };
    }

    const detail = error instanceof Error ? error.message : String(error);

    throw new Error(`${failure}: ${detail}`, { cause: error });
  }
};

const checkVersion = (runGh: RunGh): string | undefined => {
  const answer = runRefusable(
    ['stack', '--version'],
    missingCommandPattern,
    'gh stack --version failed',
    runGh,
  );

  if ('refusal' in answer) {
    return `gh-stack is not installed; ${installStep}`;
  }

  const printed = answer.output.trim();
  const match = versionPattern.exec(printed);

  if (match === null) {
    return `gh-stack prints no release version ('${printed}'); ${installStep}`;
  }

  const version = match.slice(1).map(Number);

  if (isBelowMinimum(version)) {
    return `gh-stack ${version.join('.')} is older than ${minimumVersion.join('.')}; ${installStep}`;
  }

  return undefined;
};

const checkStacksApi = (runGh: RunGh): string | undefined => {
  const answer = runRefusable(
    ['api', 'repos/{owner}/{repo}/stacks?per_page=1'],
    notFoundPattern,
    'the Stacks API call failed',
    runGh,
  );

  if ('refusal' in answer) {
    return (
      'the repository has stacked pull requests turned off, as the Stacks API answers 404; turn ' +
      "them on in the repository's settings"
    );
  }

  return undefined;
};

export const checkStackTools = (runGh: RunGh): string | undefined =>
  checkVersion(runGh) ?? checkStacksApi(runGh);
