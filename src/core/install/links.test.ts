import { mkdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'vitest';

import { applyInstall } from './apply.ts';
import {
  commandLinkFor,
  makeFolder,
  makeHome,
  makeSource,
  pathsFor,
  runInstall,
} from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall', () => {
  test('links each skill and rule into Claude Code and skips harnesses without a folder', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan).toEqual({
      actions: [
        {
          kind: 'link',
          path: join(home, '.claude/skills/brainstorm'),
          target: join(source, 'skills/brainstorm'),
        },
        {
          kind: 'link',
          path: join(home, '.claude/skills/tdd'),
          target: join(source, 'skills/tdd'),
        },
        {
          kind: 'link',
          path: join(home, '.claude/rules/coding.md'),
          target: join(source, 'rules/coding.md'),
        },
        {
          kind: 'link',
          path: join(home, '.claude/rules/writing.md'),
          target: join(source, 'rules/writing.md'),
        },
        commandLinkFor(home, source),
      ],
      conflicts: [],
      skipped: [
        { harness: 'Codex', folder: join(home, '.codex') },
        { harness: 'Pi', folder: join(home, '.pi/agent') },
        { harness: 'Antigravity', folder: join(home, '.gemini/config') },
      ],
    });
  });

  test('links the fyr command into ~/.local/bin even when no harness exists', async () => {
    const source = makeSource();
    const home = makeHome([]);

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions).toEqual([
      { kind: 'link', path: join(home, '.local/bin/fyr'), target: join(source, 'src/cli.ts') },
    ]);
  });

  test('reports a fyr command in ~/.local/bin that fyr does not own as a conflict', async () => {
    const source = makeSource();
    const home = makeHome(['.local/bin']);
    writeFileSync(join(home, '.local/bin/fyr'), '#!/bin/sh\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.local/bin/fyr'), reason: 'a file that fyr does not own' },
    ]);
  });

  test('reports a fyr command that links outside the source src folder as a conflict', async () => {
    const source = makeSource();
    const home = makeHome(['.local/bin']);
    symlinkSync(join(source, 'skills/tdd'), join(home, '.local/bin/fyr'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.local/bin/fyr'), reason: `a link to ${join(source, 'skills/tdd')}` },
    ]);
  });

  test('reports ~/.local/bin as a conflict when it is a file', async () => {
    const source = makeSource();
    const home = makeHome(['.local']);
    writeFileSync(join(home, '.local/bin'), '');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.local/bin'), reason: 'a file where fyr needs a folder' },
    ]);
  });

  test('relinks a link into the source that points at the wrong skill', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(join(source, 'skills/brainstorm'), join(home, '.claude/skills/tdd'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions).toContainEqual({
      kind: 'relink',
      path: join(home, '.claude/skills/tdd'),
      target: join(source, 'skills/tdd'),
      previousTarget: join(source, 'skills/brainstorm'),
    });
  });

  test('removes links into the source whose skill or rule is gone and keeps everything else', async () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills/own-skill'), { recursive: true });
    mkdirSync(join(home, '.claude/rules'));
    symlinkSync(join(source, 'skills/retired'), join(home, '.claude/skills/retired'));
    symlinkSync(join(source, 'rules/old.md'), join(home, '.claude/rules/old.md'));
    symlinkSync(join(other, 'skills/elsewhere'), join(home, '.claude/skills/elsewhere'));
    writeFileSync(join(home, '.claude/rules/mine.md'), '# Mine\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));
    const removals = plan.actions.filter((action) => action.kind === 'remove');

    expect(removals).toEqual([
      {
        kind: 'remove',
        path: join(home, '.claude/skills/retired'),
        previousTarget: join(source, 'skills/retired'),
      },
      {
        kind: 'remove',
        path: join(home, '.claude/rules/old.md'),
        previousTarget: join(source, 'rules/old.md'),
      },
    ]);
  });

  test('reports a conflict for each path fyr does not own where a link must go', async () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills/tdd'), { recursive: true });
    symlinkSync(join(other, 'brainstorm'), join(home, '.claude/skills/brainstorm'));
    mkdirSync(join(home, '.claude/rules'));
    writeFileSync(join(home, '.claude/rules/coding.md'), '# Mine\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.claude/skills/brainstorm'),
        reason: `a link to ${join(other, 'brainstorm')}`,
      },
      { path: join(home, '.claude/skills/tdd'), reason: 'a folder that fyr does not own' },
      { path: join(home, '.claude/rules/coding.md'), reason: 'a file that fyr does not own' },
    ]);

    expect(plan.actions).toContainEqual({
      kind: 'link',
      path: join(home, '.claude/rules/writing.md'),
      target: join(source, 'rules/writing.md'),
    });
  });
});

describe('planInstall with unusual home folders', () => {
  test('links skills once when the Claude Code skills folder links to the shared folder', async () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex', '.agents/skills']);
    symlinkSync(join(home, '.agents/skills'), join(home, '.claude/skills'));

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(readlinkSync(join(home, '.agents/skills/tdd'))).toBe(join(source, 'skills/tdd'));

    const next = await runInstall(planInstall(pathsFor(home, source)));

    expect(next.actions).toEqual([]);
    expect(next.conflicts).toEqual([]);
  });

  test('reports a conflict when a skills folder is a file', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    writeFileSync(join(home, '.claude/skills'), 'Not a folder.\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.claude/skills'), reason: 'a file where fyr needs a folder' },
    ]);
  });

  test('reports a conflict when a rules folder is a link to nothing', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    symlinkSync(join(home, 'gone'), join(home, '.claude/rules'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.claude/rules'),
        reason: `a link to ${join(home, 'gone')}, which does not exist`,
      },
    ]);
  });

  test('judges a relative link from the real folder that holds it', async () => {
    const source = makeSource();
    const home = makeHome(['.claude', 'real/deep/skills']);
    const realFolder = join(home, 'real/deep/skills');
    symlinkSync(realFolder, join(home, '.claude/skills'));
    symlinkSync(relative(realFolder, join(source, 'skills/tdd')), join(realFolder, 'tdd'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([]);

    expect(plan.actions.map((action) => action.path)).not.toContain(
      join(home, '.claude/skills/tdd'),
    );
  });

  test('keeps a link into a sibling folder whose name starts like the source folder', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(`${join(source, 'skills')}-old/x`, join(home, '.claude/skills/x'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
  });
});

describe('planInstall with links and folders that mislead', () => {
  test('keeps a link whose written path passes through the source but leaves it on disk', async () => {
    const source = makeSource();
    const outside = makeFolder();
    const home = makeHome(['.claude']);
    mkdirSync(join(outside, 'nested'));
    writeFileSync(join(outside, 'retired'), 'Not fyr.\n');
    symlinkSync(join(outside, 'nested'), join(source, 'skills/bridge'));
    mkdirSync(join(home, '.claude/skills'));

    symlinkSync(
      `${join(source, 'skills/bridge')}/../retired`,
      join(home, '.claude/skills/retired'),
    );

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
  });

  test.each([
    [
      'a relative path',
      (source: string, folder: string) => relative(folder, join(source, 'skills/gone')),
    ],
    ['a path with ..', (source: string) => `${join(source, 'skills/x')}/../gone`],
  ])('keeps a link to nothing that holds %s', async (_description, makeTarget) => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const folder = join(home, '.claude/skills');
    symlinkSync(makeTarget(source, folder), join(folder, 'gone'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
  });

  test('reports a conflict when the Claude Code rules folder is the skills folder', async () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    symlinkSync(join(home, '.claude/skills'), join(home, '.claude/rules'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.claude/rules'),
        reason: `the same folder as ${join(home, '.claude/skills')}, which needs other links`,
      },
    ]);
  });

  test('reports a conflict when a parent of the shared skills folder is a file', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.agents'), 'Not a folder.\n');

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.agents/skills'),
        reason: `${join(home, '.agents')} is a file where fyr needs a folder`,
      },
    ]);
  });

  test('reports a conflict when a folder is a link that loops', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    symlinkSync(join(home, '.claude/rules'), join(home, '.claude/rules'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.claude/rules'), reason: 'a link that loops' },
    ]);
  });
});

describe('planInstall with folders that share one real location', () => {
  test('reports a conflict when a parent of the shared skills folder links to nothing', async () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, 'missing'), join(home, '.agents'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.agents/skills'),
        reason: `${join(home, '.agents')} is a link to ${join(home, 'missing')}, which does not exist`,
      },
    ]);
  });

  test('reports a conflict when a parent of the shared skills folder is a link that loops', async () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, '.agents'), join(home, '.agents'));

    const plan = await runInstall(planInstall(pathsFor(home, source)));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.agents/skills'),
        reason: `${join(home, '.agents')} is a link that loops`,
      },
    ]);
  });

  test('links skills once when the shared folder will be made inside the Claude Code folder', async () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, '.claude'), join(home, '.agents'));

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(await runInstall(planInstall(pathsFor(home, source)))).toMatchObject({
      actions: [],
      conflicts: [],
    });
  });
});
