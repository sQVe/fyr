import { spawnSync } from 'node:child_process';

export type RunGh = (ghArguments: string[]) => string;

export class GhExitError extends Error {
  readonly exitStatus: number | null;

  constructor(message: string, exitStatus: number | null) {
    super(message);
    this.name = 'GhExitError';
    this.exitStatus = exitStatus;
  }
}

const maxOutputBytes = 1_073_741_824;

export const runGhProcess: RunGh = (ghArguments) => {
  const result = spawnSync('gh', ghArguments, { encoding: 'utf8', maxBuffer: maxOutputBytes });

  if (result.error !== undefined) {
    throw new Error(`gh could not start: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || `gh exited with status ${result.status}`;

    throw new GhExitError(detail, result.status);
  }

  return result.stdout;
};
