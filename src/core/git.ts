import { CommandFailureError, runCommand } from './process.ts';

export type RunGit = (gitArguments: string[], environment?: NodeJS.ProcessEnv) => string;

// Exit status 1 is an answer for some calls: `--verify --quiet` finds no object, and `merge-tree`
// finds a conflict. Git exits with another status on an error.
export const exitedWithStatusOne = (error: unknown): boolean =>
  error instanceof CommandFailureError && error.exitStatus === 1;

export const runGitProcess: RunGit = (gitArguments, environment) =>
  runCommand('git', gitArguments, environment);

// A bare repository's HEAD names a branch that no checkout holds.
export const readCurrentBranch = (runGit: RunGit): string | undefined => {
  if (runGit(['rev-parse', '--is-bare-repository']) === 'true\n') {
    return undefined;
  }

  const output = runGit(['branch', '--show-current']);
  const branch = output.endsWith('\n') ? output.slice(0, -1) : output;

  return branch === '' ? undefined : branch;
};
