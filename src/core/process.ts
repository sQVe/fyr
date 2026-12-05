import { kill } from 'node:process';

export const hasErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

// Signal 0 only asks whether the process exists. A process of another user answers `EPERM`, so only
// `ESRCH` says that it is gone.
export const processHasExited = (processIdentifier: number): boolean => {
  try {
    kill(processIdentifier, 0);

    return false;
  } catch (error) {
    return hasErrorCode(error, 'ESRCH');
  }
};
