import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { runInstall } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

test('reports a conflict for an instructions file that is not a regular file', async () => {
  const source = makeTemporaryFolder('fyr-install-');
  const home = makeTemporaryFolder('fyr-install-');
  mkdirSync(join(source, 'skills'));
  mkdirSync(join(source, 'rules'));
  mkdirSync(join(home, '.pi/agent'), { recursive: true });
  const path = join(home, '.pi/agent/AGENTS.md');
  execFileSync('mkfifo', [path]);

  const plan = await runInstall(
    planInstall({
      home,
      source,
      claudeHome: join(home, '.claude'),
      codexHome: join(home, '.codex'),
    }),
  );

  expect(plan.conflicts).toEqual([{ path, reason: 'a special file where fyr needs a file' }]);
});
