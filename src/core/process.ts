import { kill } from 'node:process';

// What a write needs of the process: a write to a file descriptor, as `writeSync` of `node:fs`
// makes it, and a pause.
export interface WriteEffects {
  write: (fileDescriptor: number, data: Uint8Array) => number;
  sleep: (milliseconds: number) => void;
}

const fullPipeRetryMilliseconds = 10;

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

export const sleepProcess = (milliseconds: number): void => {
  const neverNotified = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

  Atomics.wait(neverNotified, 0, 0, milliseconds);
};

// Writes all of `text` before it returns. A stream of the process queues what a pipe does not take
// at once, and the queue empties only while the event loop runs. Node sets the pipes of the process
// to answer at once, so one write may take a part of the text, or fail with `EAGAIN` on a full pipe.
export const writeNow = (fileDescriptor: number, text: string, effects: WriteEffects): void => {
  let rest: Uint8Array = Buffer.from(text);

  while (rest.length > 0) {
    try {
      const written = effects.write(fileDescriptor, rest);

      rest = rest.subarray(written);
    } catch (error) {
      if (!hasErrorCode(error, 'EAGAIN')) {
        throw error;
      }

      effects.sleep(fullPipeRetryMilliseconds);
    }
  }
};
