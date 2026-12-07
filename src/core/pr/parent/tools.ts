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

// gh exits with a status of its own when it has no such command or GitHub refuses. Any other error
// is a failed call, not a missing tool.
const runRefusable = (
  ghArguments: string[],
  runGh: RunGh,
): { output: string } | { refusal: string } => {
  try {
    return { output: runGh(ghArguments) };
  } catch (error) {
    if (!hasGhExitStatus(error)) {
      throw error;
    }

    return { refusal: error.message };
  }
};

const checkVersion = (runGh: RunGh): string | undefined => {
  const answer = runRefusable(['stack', '--version'], runGh);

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

// A repository with stacked pull requests turned off answers 404.
const checkStacksApi = (runGh: RunGh): string | undefined => {
  const answer = runRefusable(['api', 'repos/{owner}/{repo}/stacks?per_page=1'], runGh);

  if ('refusal' in answer) {
    return (
      `the Stacks API refused: ${answer.refusal}; turn on stacked pull requests in the ` +
      "repository's settings"
    );
  }

  return undefined;
};

export const checkStackTools = (runGh: RunGh): string | undefined =>
  checkVersion(runGh) ?? checkStacksApi(runGh);
