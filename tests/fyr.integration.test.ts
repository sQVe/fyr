import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { makeTemporaryFolder } from './temporaryFolders.ts';

test('runs fyr through a link to the original executable path', () => {
  const binDirectory = makeTemporaryFolder('fyr-bin-');
  const executable = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const command = join(binDirectory, 'fyr');
  symlinkSync(executable, command);

  const result = spawnSync(command, ['--help'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });

  expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
    status: 0,
    stdout: 'Usage: fyr [--help]\n       fyr install [--dry-run | --check]\n',
    stderr: '',
  });
});
