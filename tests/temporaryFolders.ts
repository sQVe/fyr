import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { onTestFinished } from 'vitest';

const ownerOnly = 0o700;

// Tests may take every permission away from a folder, which stops `rmSync` from reading it.
const restoreOwnerAccess = (folder: string): void => {
  chmodSync(folder, ownerOnly);

  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      restoreOwnerAccess(join(folder, entry.name));
    }
  }
};

export const makeTemporaryFolder = (prefix: string): string => {
  const folder = mkdtempSync(join(tmpdir(), prefix));

  onTestFinished(() => {
    restoreOwnerAccess(folder);
    rmSync(folder, { recursive: true, force: true });
  });

  // The code under test compares real paths, and `tmpdir()` is a link on some systems, such as macOS.
  return realpathSync.native(folder);
};
