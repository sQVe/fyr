import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { makeGhExecutable } from './ghExecutable.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('runs tools from a runner PATH folder whose name holds shell syntax', () => {
  const toolFolder = join(makeTemporaryFolder('fyr-tools-'), 'a"b$HOME`c\'d');
  mkdirSync(toolFolder);
  writeFileSync(join(toolFolder, 'answer'), '#!/bin/sh\necho answer\n', { mode: 0o755 });
  vi.stubEnv('PATH', toolFolder);
  const folder = makeGhExecutable('answer');

  const result = spawnSync(join(folder, 'gh'), { encoding: 'utf8', env: { PATH: folder } });

  expect({ status: result.status, stdout: result.stdout }).toEqual({
    status: 0,
    stdout: 'answer\n',
  });
});
