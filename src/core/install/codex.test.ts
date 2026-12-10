import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { expectedBlock, makeHome, makeSource, pathsFor, runInstall } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall for Codex', () => {
  test('writes the block into a non-empty AGENTS.override.md, which Codex reads first', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.override.md'), '# Override\n');
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Base\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({
        path: join(home, '.codex/AGENTS.override.md'),
        text: `${expectedBlock}\n\n# Override\n`,
      }),
    ]);
  });

  test('writes the block into AGENTS.md when AGENTS.override.md holds only whitespace', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.override.md'), ' \n\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({ path: join(home, '.codex/AGENTS.md') }),
    ]);
  });
});

describe('planInstall for more than one account, edge cases', () => {
  test('writes the block into a non-empty AGENTS.override.md in a found Codex account', async () => {
    const source = makeSource();
    const home = makeHome(['.codex_work']);
    writeFileSync(join(home, '.codex_work/AGENTS.override.md'), '# Override\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({ path: join(home, '.codex_work/AGENTS.override.md') }),
    ]);
  });
});

describe('planInstall with links and folders that mislead', () => {
  test('reports a conflict for an AGENTS.override.md that is a folder', async () => {
    const source = makeSource();
    const home = makeHome(['.codex/AGENTS.override.md']);

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.codex/AGENTS.override.md'),
        reason: 'a folder where fyr needs a file',
      },
    ]);
  });

  test('reports a conflict for an AGENTS.override.md that links to nothing', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    symlinkSync(join(home, 'gone.md'), join(home, '.codex/AGENTS.override.md'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.codex/AGENTS.override.md'),
        reason: `a link to ${join(home, 'gone.md')}, which does not exist`,
      },
    ]);
  });
});
