import { spawnSync } from 'node:child_process';

export const makeEndedProcessId = (): number => {
  const result = spawnSync(process.execPath, ['--version']);

  if (result.error !== undefined) {
    throw new Error('Node could not start to create the ended process ID', { cause: result.error });
  }

  if (result.status !== 0) {
    throw new Error(
      `Node exited with status ${String(result.status)} before creating the ended process ID`,
    );
  }

  return result.pid;
};
