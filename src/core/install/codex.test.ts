import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { expectedBlock, makeHome, makeSource, pathsFor } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall for Codex', () => {
  it.effect('writes the block into a non-empty AGENTS.override.md, which Codex reads first', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      writeFileSync(join(home, '.codex/AGENTS.override.md'), '# Override\n');
      writeFileSync(join(home, '.codex/AGENTS.md'), '# Base\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
        expect.objectContaining({
          path: join(home, '.codex/AGENTS.override.md'),
          text: `${expectedBlock}\n\n# Override\n`,
        }),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('writes the block into AGENTS.md when AGENTS.override.md holds only whitespace', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      writeFileSync(join(home, '.codex/AGENTS.override.md'), ' \n\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
        expect.objectContaining({ path: join(home, '.codex/AGENTS.md') }),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall for more than one account, edge cases', () => {
  it.effect('writes the block into a non-empty AGENTS.override.md in a found Codex account', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex_work']);
      writeFileSync(join(home, '.codex_work/AGENTS.override.md'), '# Override\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
        expect.objectContaining({ path: join(home, '.codex_work/AGENTS.override.md') }),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with links and folders that mislead', () => {
  it.effect('reports a conflict for an AGENTS.override.md that is a folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex/AGENTS.override.md']);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.codex/AGENTS.override.md'),
          reason: 'a folder where fyr needs a file',
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict for an AGENTS.override.md that links to nothing', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      symlinkSync(join(home, 'gone.md'), join(home, '.codex/AGENTS.override.md'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.codex/AGENTS.override.md'),
          reason: `a link to ${join(home, 'gone.md')}, which does not exist`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
