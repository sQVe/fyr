import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { makeEndedProcessId } from './endedProcess.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const useExecutable = (executable: string, action: () => void): void => {
  const originalExecutable = process.execPath;
  process.execPath = executable;

  try {
    action();
  } finally {
    process.execPath = originalExecutable;
  }
};

describe('makeEndedProcessId', () => {
  test('throws when Node cannot start', () => {
    const folder = makeTemporaryFolder('fyr-ended-process-');
    const executable = join(folder, 'node');

    useExecutable(executable, () => {
      expect(() => makeEndedProcessId()).toThrow(
        expect.objectContaining({ message: 'Node could not start to create the ended process ID' }),
      );
    });
  });

  test('throws when Node exits unsuccessfully', () => {
    const folder = makeTemporaryFolder('fyr-ended-process-');
    const executable = join(folder, 'node');
    writeFileSync(executable, '#!/bin/sh\nexit 1\n');
    chmodSync(executable, 0o700);

    useExecutable(executable, () => {
      expect(() => makeEndedProcessId()).toThrow(
        expect.objectContaining({
          message: 'Node exited with status 1 before creating the ended process ID',
        }),
      );
    });
  });
});
