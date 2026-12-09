import { spawnSync } from 'node:child_process';

export const makeEndedProcessId = (): number => {
  const result = spawnSync(process.execPath, ['--version']);

  return result.pid;
};
