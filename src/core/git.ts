import { runCommand } from './process.ts';

export type RunGit = (gitArguments: string[]) => string;

// A git call that fails without a message, as `--verify --quiet` does for a missing name and
// `merge-tree` does for a conflict, reaches the caller as this text. Any other failure is an error.
export const isSilentFailure = (error: unknown): boolean =>
  error instanceof Error && error.message === 'git exited with status 1';

export const runGitProcess: RunGit = (gitArguments) => runCommand('git', gitArguments);

// A bare repository's HEAD names a branch that no checkout holds.
export const readCurrentBranch = (runGit: RunGit): string | undefined => {
  if (runGit(['rev-parse', '--is-bare-repository']) === 'true\n') {
    return undefined;
  }

  const output = runGit(['branch', '--show-current']);
  const branch = output.endsWith('\n') ? output.slice(0, -1) : output;

  return branch === '' ? undefined : branch;
};
