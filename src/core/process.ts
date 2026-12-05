import { kill } from 'node:process';

// Signal 0 only asks whether the process exists. A process of another user answers `EPERM`, so only
// `ESRCH` says that it is gone.
export const processHasExited = (processIdentifier: number): boolean => {
  try {
    kill(processIdentifier, 0);

    return false;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH';
  }
};
