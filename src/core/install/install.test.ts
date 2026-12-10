import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { applyInstall } from './apply.ts';
import {
  allHarnesses,
  commandLinkFor,
  expectedBlock,
  makeHome,
  makeSource,
  pathsFor,
  runInstall,
} from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall', () => {
  test('links skills once into the folder Codex and Pi share and writes a block for each', async () => {
    const source = makeSource();
    const home = makeHome(['.codex', '.pi/agent']);

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions).toEqual([
      {
        kind: 'link',
        path: join(home, '.agents/skills/brainstorm'),
        target: join(source, 'skills/brainstorm'),
      },
      { kind: 'link', path: join(home, '.agents/skills/tdd'), target: join(source, 'skills/tdd') },
      {
        kind: 'writeBlock',
        path: join(home, '.codex/AGENTS.md'),
        destination: join(home, '.codex/AGENTS.md'),
        text: `${expectedBlock}\n`,
        previousText: undefined,
        previousLineCount: undefined,
        lineCount: 5,
      },
      {
        kind: 'writeBlock',
        path: join(home, '.pi/agent/AGENTS.md'),
        destination: join(home, '.pi/agent/AGENTS.md'),
        text: `${expectedBlock}\n`,
        previousText: undefined,
        previousLineCount: undefined,
        lineCount: 5,
      },
      commandLinkFor(home, source),
    ]);
  });

  test('plans nothing when every link and block is current', async () => {
    const source = makeSource();
    const home = makeHome(allHarnesses);

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(await runInstall(planInstall(pathsFor(home, source)))).toEqual({
      actions: [],
      conflicts: [],
      skipped: [],
    });
  });
});

describe('installing twice', () => {
  const harnessChoices = [
    [],
    ['.claude'],
    ['.codex'],
    ['.pi/agent'],
    ['.claude', '.codex'],
    ['.codex', '.pi/agent'],
    ['.claude', '.pi/agent'],
    allHarnesses,
  ];

  const instructionsChoices = [
    undefined,
    'Mine\n',
    'A\n<!-- fyr:start -->\nold\n<!-- fyr:end -->\nB\n',
    `${expectedBlock}\n`,
  ];

  const skillLinkChoices = ['missing', 'wrongSkill', 'retiredSkill'] as const;

  const states = harnessChoices.flatMap((folders) =>
    instructionsChoices.flatMap((instructions) =>
      skillLinkChoices.map((skillLink) => ({ folders, instructions, skillLink })),
    ),
  );

  test.each(states)(
    'leaves nothing to do from %o',
    async ({ folders, instructions, skillLink }) => {
      const source = makeSource();
      const home = makeHome(folders);
      const instructionsPath = join(home, '.codex/AGENTS.md');

      if (instructions !== undefined && folders.includes('.codex')) {
        writeFileSync(instructionsPath, instructions);
      }

      if (skillLink !== 'missing' && folders.includes('.claude')) {
        const skillName = skillLink === 'wrongSkill' ? 'brainstorm' : 'retired';
        mkdirSync(join(home, '.claude/skills'));
        symlinkSync(join(source, 'skills', skillName), join(home, '.claude/skills/tdd'));
      }

      const plan = await runInstall(planInstall(pathsFor(home, source)));

      await runInstall(applyInstall(plan));

      const next = await runInstall(planInstall(pathsFor(home, source)));

      expect(next.actions).toEqual([]);
    },
  );
});
