import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { makeGhExecutable } from './ghExecutable.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('runs tools from the runner PATH when an entry holds shell syntax', () => {
  vi.stubEnv('PATH', `/opt/a"b$HOME\`c':${process.env['PATH'] ?? ''}`);
  const folder = makeGhExecutable("cat <<'TEXT'\nanswer\nTEXT");

  const result = spawnSync(join(folder, 'gh'), { encoding: 'utf8', env: { PATH: folder } });

  expect({ status: result.status, stdout: result.stdout }).toEqual({
    status: 0,
    stdout: 'answer\n',
  });
});
