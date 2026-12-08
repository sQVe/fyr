import { hasGhExitStatus, httpStatusesOf } from '../gh/gh.ts';
import type { GhCommandError, RunGh } from '../gh/gh.ts';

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
const isMissingCommand = (error: GhCommandError): boolean =>
  /unknown command "stack"/u.test(error.message);

const notFound = 404;

// gh-stack answers 404 when the repository has stacked pull requests turned off.
const isNotFound = (error: GhCommandError): boolean => httpStatusesOf(error).includes(notFound);

// Only a refusal that `isRefusal` accepts is an answer. Any other error is a failed call.
const runRefusable = (
  ghArguments: string[],
  isRefusal: (error: GhCommandError) => boolean,
  failure: string,
  runGh: RunGh,
): { output: string } | { refusal: string } => {
  try {
    return { output: runGh(ghArguments) };
  } catch (error) {
    if (hasGhExitStatus(error) && isRefusal(error)) {
      return { refusal: error.message };
    }

    const detail = error instanceof Error ? error.message : String(error);

    throw new Error(`${failure}: ${detail}`, { cause: error });
  }
};

const checkVersion = (runGh: RunGh): string | undefined => {
  const answer = runRefusable(
    ['stack', '--version'],
    isMissingCommand,
    'gh stack --version failed',
    runGh,
  );

  if ('refusal' in answer) {
    return `gh-stack is not installed; ${installStep}`;
  }

  const match = versionPattern.exec(answer.output.trim());

  // A version that is not a release, such as `dev` from a source build, passes.
  if (match === null) {
    return undefined;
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
    isNotFound,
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
