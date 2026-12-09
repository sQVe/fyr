import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { quoteForShell } from '../src/core/pr/parent/parent.ts';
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
// The script also searches the test runner's `PATH`, so it can run tools such as `cat` by name
// on systems that keep them outside `/bin`.
export const makeGhExecutable = (script: string): string => {
  const folder = makeTemporaryFolder('fyr-gh-');
  const executable = join(folder, 'gh');
  const runnerPath = quoteForShell(process.env['PATH'] ?? '');

  writeFileSync(executable, `#!/bin/sh\nPATH="$PATH":${runnerPath}\n${script}\n`);
  chmodSync(executable, 0o755);

  return folder;
};
