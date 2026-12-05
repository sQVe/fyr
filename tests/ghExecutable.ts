import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeRepositoryResponse } from './pullRequestResponse.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

// Lines of a `gh` script that answer the call that asks which repository gh uses. They leave
// every other call to the lines after them.
export const answerRepositoryLookup = [
  'case "$*" in',
  '  *number=*|*branch=*) ;;',
  `  *'owner={owner}'*) printf '%s\\n' '${makeRepositoryResponse()}'; exit 0 ;;`,
  'esac',
].join('\n');

// Returns a folder to use as `PATH`. Its `gh` runs `script` with `sh` in place of the real gh.
export const makeGhExecutable = (script: string): string => {
  const folder = makeTemporaryFolder('fyr-gh-');
  const executable = join(folder, 'gh');

  writeFileSync(executable, `#!/bin/sh\n${script}\n`);
  chmodSync(executable, 0o755);

  return folder;
};
