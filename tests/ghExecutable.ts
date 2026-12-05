import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeTemporaryFolder } from './temporaryFolders.ts';

// Returns a folder to use as `PATH`. Its `gh` runs `script` with `sh` in place of the real gh.
export const makeGhExecutable = (script: string): string => {
  const folder = makeTemporaryFolder('fyr-gh-');
  const executable = join(folder, 'gh');

  writeFileSync(executable, `#!/bin/sh\n${script}\n`);
  chmodSync(executable, 0o755);

  return folder;
};
