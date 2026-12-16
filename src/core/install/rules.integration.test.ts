import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { expect } from 'vitest';

import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { planInstall } from './install.ts';

it.effect('reports a conflict for an instructions file that is not a regular file', () =>
  Effect.gen(function* () {
    const source = makeTemporaryFolder('fyr-install-');
    const home = makeTemporaryFolder('fyr-install-');
    mkdirSync(join(source, 'skills'));
    mkdirSync(join(source, 'external-skills'));
    mkdirSync(join(source, 'rules'));
    mkdirSync(join(home, '.pi/agent'), { recursive: true });
    const path = join(home, '.pi/agent/AGENTS.md');
    execFileSync('mkfifo', [path]);

    const plan = yield* planInstall({
      home,
      source,
      claudeHome: join(home, '.claude'),
      codexHome: join(home, '.codex'),
    });

    expect(plan.conflicts).toEqual([{ path, reason: 'a special file where fyr needs a file' }]);
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);
