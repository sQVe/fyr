import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { applyInstall } from './apply.ts';
import {
  allHarnesses,
  commandLinkFor,
  expectedBlock,
  makeHome,
  makeSource,
  pathsFor,
} from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall', () => {
  it.effect(
    'links skills once into the folder Codex and Pi share and writes a block for each',
    () =>
      Effect.gen(function* () {
        const source = makeSource();
        const home = makeHome(['.codex', '.pi/agent']);

        const plan = yield* planInstall(pathsFor(home, source));

        expect(plan.actions).toEqual([
          {
            kind: 'link',
            path: join(home, '.agents/skills/brainstorm'),
            target: join(source, 'skills/brainstorm'),
          },
          {
            kind: 'link',
            path: join(home, '.agents/skills/tdd'),
            target: join(source, 'skills/tdd'),
          },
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
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('plans nothing when every link and block is current', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(allHarnesses);

      yield* applyInstall(yield* planInstall(pathsFor(home, source)));

      expect(yield* planInstall(pathsFor(home, source))).toEqual({
        actions: [],
        conflicts: [],
        skipped: [],
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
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

  it.effect.each(states)('leaves nothing to do from %o', ({ folders, instructions, skillLink }) =>
    Effect.gen(function* () {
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

      const plan = yield* planInstall(pathsFor(home, source));

      yield* applyInstall(plan);

      const next = yield* planInstall(pathsFor(home, source));

      expect(next.actions).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
