import { mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { applyInstall } from './apply.ts';
import { commandLinkFor, makeFolder, makeHome, makeSource, pathsFor } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall', () => {
  it.effect('links each skill and rule into Claude Code and skips harnesses without a folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);

      const plan = yield* planInstall(pathsFor(home, source));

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
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('links the fyr command into ~/.local/bin even when no harness exists', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome([]);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions).toEqual([
        { kind: 'link', path: join(home, '.local/bin/fyr'), target: join(source, 'src/cli.ts') },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a fyr command in ~/.local/bin that fyr does not own as a conflict', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.local/bin']);
      writeFileSync(join(home, '.local/bin/fyr'), '#!/bin/sh\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: join(home, '.local/bin/fyr'), reason: 'a file that fyr does not own' },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a fyr command that links outside the source src folder as a conflict', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.local/bin']);
      symlinkSync(join(source, 'skills/tdd'), join(home, '.local/bin/fyr'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: join(home, '.local/bin/fyr'), reason: `a link to ${join(source, 'skills/tdd')}` },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports ~/.local/bin as a conflict when it is a file', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.local']);
      writeFileSync(join(home, '.local/bin'), '');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: join(home, '.local/bin'), reason: 'a file where fyr needs a folder' },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('relinks a link into the source that points at the wrong skill', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);
      mkdirSync(join(home, '.claude/skills'));
      symlinkSync(join(source, 'skills/brainstorm'), join(home, '.claude/skills/tdd'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions).toContainEqual({
        kind: 'relink',
        path: join(home, '.claude/skills/tdd'),
        target: join(source, 'skills/tdd'),
        previousTarget: join(source, 'skills/brainstorm'),
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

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

    const planned = planInstall(pathsFor(home, source)).pipe(Effect.provide(NodeFileSystem.layer));
    const plan = await Effect.runPromise(planned);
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

  it.effect('reports a conflict for each path fyr does not own where a link must go', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const other = makeFolder();
      const home = makeHome(['.claude']);
      mkdirSync(join(home, '.claude/skills/tdd'), { recursive: true });
      symlinkSync(join(other, 'brainstorm'), join(home, '.claude/skills/brainstorm'));
      mkdirSync(join(home, '.claude/rules'));
      writeFileSync(join(home, '.claude/rules/coding.md'), '# Mine\n');

      const plan = yield* planInstall(pathsFor(home, source));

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
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall for external skills', () => {
  it.effect('links an external skill beside the fyr skills and removes it once it is gone', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude', '.codex', '.gemini/config']);
      const external = join(source, 'external-skills/outside');
      mkdirSync(external);

      yield* applyInstall(yield* planInstall(pathsFor(home, source)));

      expect(readlinkSync(join(home, '.claude/skills/outside'))).toBe(external);
      expect(readlinkSync(join(home, '.agents/skills/outside'))).toBe(external);
      expect(readlinkSync(join(home, '.gemini/config/skills/outside'))).toBe(external);
      expect(readlinkSync(join(home, '.claude/skills/tdd'))).toBe(join(source, 'skills/tdd'));
      expect((yield* planInstall(pathsFor(home, source))).actions).toEqual([]);

      rmSync(external, { recursive: true });

      const next = yield* planInstall(pathsFor(home, source));

      expect(next.actions).toEqual([
        { kind: 'remove', path: join(home, '.claude/skills/outside'), previousTarget: external },
        { kind: 'remove', path: join(home, '.agents/skills/outside'), previousTarget: external },
        {
          kind: 'remove',
          path: join(home, '.gemini/config/skills/outside'),
          previousTarget: external,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with unusual home folders', () => {
  it.effect('links skills once when the Claude Code skills folder links to the shared folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude', '.codex', '.agents/skills']);
      symlinkSync(join(home, '.agents/skills'), join(home, '.claude/skills'));

      yield* applyInstall(yield* planInstall(pathsFor(home, source)));

      expect(readlinkSync(join(home, '.agents/skills/tdd'))).toBe(join(source, 'skills/tdd'));

      const next = yield* planInstall(pathsFor(home, source));

      expect(next.actions).toEqual([]);
      expect(next.conflicts).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict when a skills folder is a file', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);
      writeFileSync(join(home, '.claude/skills'), 'Not a folder.\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: join(home, '.claude/skills'), reason: 'a file where fyr needs a folder' },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict when a rules folder is a link to nothing', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);
      symlinkSync(join(home, 'gone'), join(home, '.claude/rules'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.claude/rules'),
          reason: `a link to ${join(home, 'gone')}, which does not exist`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('judges a relative link from the real folder that holds it', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude', 'real/deep/skills']);
      const realFolder = join(home, 'real/deep/skills');
      symlinkSync(realFolder, join(home, '.claude/skills'));
      symlinkSync(relative(realFolder, join(source, 'skills/tdd')), join(realFolder, 'tdd'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([]);

      expect(plan.actions.map((action) => action.path)).not.toContain(
        join(home, '.claude/skills/tdd'),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('keeps a link into a sibling folder whose name starts like the source folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);
      mkdirSync(join(home, '.claude/skills'));
      symlinkSync(`${join(source, 'skills')}-old/x`, join(home, '.claude/skills/x'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with links and folders that mislead', () => {
  it.effect('keeps a link whose written path passes through the source but leaves it on disk', () =>
    Effect.gen(function* () {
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

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    [
      'a relative path',
      (source: string, folder: string) => relative(folder, join(source, 'skills/gone')),
    ],
    ['a path with ..', (source: string) => `${join(source, 'skills/x')}/../gone`],
  ] as const)('keeps a link to nothing that holds %s', ([_description, makeTarget]) =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude/skills']);
      const folder = join(home, '.claude/skills');
      symlinkSync(makeTarget(source, folder), join(folder, 'gone'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict when the Claude Code rules folder is the skills folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude/skills']);
      symlinkSync(join(home, '.claude/skills'), join(home, '.claude/rules'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.claude/rules'),
          reason: `the same folder as ${join(home, '.claude/skills')}, which needs other links`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict when a parent of the shared skills folder is a file', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      writeFileSync(join(home, '.agents'), 'Not a folder.\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.agents/skills'),
          reason: `${join(home, '.agents')} is a file where fyr needs a folder`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict when a folder is a link that loops', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);
      symlinkSync(join(home, '.claude/rules'), join(home, '.claude/rules'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: join(home, '.claude/rules'), reason: 'a link that loops' },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with folders that share one real location', () => {
  it.effect('reports a conflict when a parent of the shared skills folder links to nothing', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude', '.codex']);
      symlinkSync(join(home, 'missing'), join(home, '.agents'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.agents/skills'),
          reason: `${join(home, '.agents')} is a link to ${join(home, 'missing')}, which does not exist`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  test('reports a conflict when a parent of the shared skills folder is a link that loops', async () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, '.agents'), join(home, '.agents'));

    const planned = planInstall(pathsFor(home, source)).pipe(Effect.provide(NodeFileSystem.layer));
    const plan = await Effect.runPromise(planned);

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

    const program = Effect.gen(function* () {
      yield* applyInstall(yield* planInstall(pathsFor(home, source)));

      return yield* planInstall(pathsFor(home, source));
    }).pipe(Effect.provide(NodeFileSystem.layer));

    expect(await Effect.runPromise(program)).toMatchObject({
      actions: [],
      conflicts: [],
    });
  });
});
