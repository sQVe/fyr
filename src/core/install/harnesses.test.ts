import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { commandLinkFor, makeHome, makeSource, pathsFor } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall for Codex', () => {
  it.effect('uses the Codex home folder it is given', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['profiles/codex']);
      const codexHome = join(home, 'profiles/codex');

      const plan = yield* planInstall({
        home,
        source,
        claudeHome: join(home, '.claude'),
        codexHome,
      });

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
        expect.objectContaining({ path: join(codexHome, 'AGENTS.md') }),
      ]);

      expect(plan.skipped.map((skipped) => skipped.harness)).toEqual([
        'Claude Code',
        'Pi',
        'Antigravity',
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('skips Codex when its home folder does not exist', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome([]);
      const codexHome = join(home, 'missing-codex');

      const plan = yield* planInstall({
        home,
        source,
        claudeHome: join(home, '.claude'),
        codexHome,
      });

      expect(plan.skipped).toContainEqual({ harness: 'Codex', folder: codexHome });
      expect(plan.actions).toEqual([commandLinkFor(home, source)]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall for more than one account', () => {
  it.effect('installs into every Claude Code and Codex account folder beside the default one', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude', '.claude_work', '.codex', '.codex_work']);
      writeFileSync(join(home, '.claude.json'), '{}\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.map((action) => action.path)).toEqual([
        join(home, '.claude/skills/brainstorm'),
        join(home, '.claude/skills/tdd'),
        join(home, '.claude/rules/coding.md'),
        join(home, '.claude/rules/writing.md'),
        join(home, '.claude_work/skills/brainstorm'),
        join(home, '.claude_work/skills/tdd'),
        join(home, '.claude_work/rules/coding.md'),
        join(home, '.claude_work/rules/writing.md'),
        join(home, '.agents/skills/brainstorm'),
        join(home, '.agents/skills/tdd'),
        join(home, '.codex/AGENTS.md'),
        join(home, '.codex_work/AGENTS.md'),
        join(home, '.local/bin/fyr'),
      ]);

      expect(plan.conflicts).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('installs into the configured homes and the account folders it finds', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude', 'profiles/claude', 'profiles/codex', '.codex_work']);

      const plan = yield* planInstall({
        home,
        source,
        claudeHome: join(home, 'profiles/claude'),
        codexHome: join(home, 'profiles/codex'),
      });

      expect(plan.actions.filter((action) => action.path.endsWith('coding.md'))).toEqual([
        expect.objectContaining({ path: join(home, 'profiles/claude/rules/coding.md') }),
        expect.objectContaining({ path: join(home, '.claude/rules/coding.md') }),
      ]);

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
        expect.objectContaining({ path: join(home, 'profiles/codex/AGENTS.md') }),
        expect.objectContaining({ path: join(home, '.codex_work/AGENTS.md') }),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('ignores a file named like an account folder and leaves entries it does not own', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude_work/skills/synced']);
      writeFileSync(join(home, '.claude_notes'), 'Not an account.\n');
      writeFileSync(join(home, '.codex_backup'), 'Not an account.\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.map((action) => action.path)).toEqual([
        join(home, '.claude_work/skills/brainstorm'),
        join(home, '.claude_work/skills/tdd'),
        join(home, '.claude_work/rules/coding.md'),
        join(home, '.claude_work/rules/writing.md'),
        join(home, '.local/bin/fyr'),
      ]);

      expect(plan.conflicts).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall for more than one account, edge cases', () => {
  it.effect('skips a folder with an empty account name', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude_', '.codex_']);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions).toEqual([commandLinkFor(home, source)]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with links and folders that mislead', () => {
  it.effect('reports a conflict when the Codex home is a file', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome([]);
      writeFileSync(join(home, 'codex-home'), 'Not a folder.\n');

      const plan = yield* planInstall({
        home,
        source,
        claudeHome: join(home, '.claude'),
        codexHome: join(home, 'codex-home'),
      });

      expect(plan.conflicts).toEqual([
        { path: join(home, 'codex-home'), reason: 'a file where fyr needs a folder' },
      ]);

      expect(plan.actions).toEqual([commandLinkFor(home, source)]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall for Antigravity', () => {
  it.effect('links skills and rules into the Antigravity config folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.gemini/config']);

      const plan = yield* planInstall(pathsFor(home, source));

      const linkFor = (path: string, target: string) => ({
        kind: 'link',
        path: join(home, '.gemini/config', path),
        target: join(source, target),
      });

      expect(plan.actions).toEqual([
        linkFor('skills/brainstorm', 'skills/brainstorm'),
        linkFor('skills/tdd', 'skills/tdd'),
        linkFor('rules/coding.md', 'rules/coding.md'),
        linkFor('rules/writing.md', 'rules/writing.md'),
        commandLinkFor(home, source),
      ]);

      expect(plan.conflicts).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('skips Antigravity when its config folder does not exist', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.gemini']);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.skipped).toContainEqual({
        harness: 'Antigravity',
        folder: join(home, '.gemini/config'),
      });

      expect(plan.actions).toEqual([commandLinkFor(home, source)]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('links rules into each T3 Antigravity profile and leaves its skills to T3', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const profiles = '.t3/userdata/providers/antigravity';
      const home = makeHome(['.gemini/config', `${profiles}/one/config`, `${profiles}/two`]);
      writeFileSync(join(home, profiles, 'notes.txt'), 'Not a profile.\n');

      const plan = yield* planInstall(pathsFor(home, source));
      const paths = plan.actions.map((action) => action.path);

      expect(paths.filter((path) => path.startsWith(join(home, '.t3')))).toEqual([
        join(home, profiles, 'one/config/rules/coding.md'),
        join(home, profiles, 'one/config/rules/writing.md'),
        join(home, profiles, 'two/config/rules/coding.md'),
        join(home, profiles, 'two/config/rules/writing.md'),
      ]);

      expect(paths).toContain(join(home, '.gemini/config/skills/tdd'));
      expect(plan.conflicts).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('links only rules for a T3 Antigravity profile when Antigravity is skipped', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const profile = '.t3/userdata/providers/antigravity/one';
      const home = makeHome([profile]);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.map((action) => action.path)).toEqual([
        join(home, profile, 'config/rules/coding.md'),
        join(home, profile, 'config/rules/writing.md'),
        join(home, '.local/bin/fyr'),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('skips the T3 profiles when a file sits in their path', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const homeWithT3File = makeHome(['.claude']);
      const homeWithProfilesFile = makeHome(['.claude', '.t3/userdata/providers']);
      writeFileSync(join(homeWithT3File, '.t3'), 'Not a folder.\n');

      writeFileSync(
        join(homeWithProfilesFile, '.t3/userdata/providers/antigravity'),
        'Not a folder.\n',
      );

      for (const home of [homeWithT3File, homeWithProfilesFile]) {
        const plan = yield* planInstall(pathsFor(home, source));
        const paths = plan.actions.map((action) => action.path);

        expect(paths).toContain(join(home, '.claude/rules/coding.md'));
        expect(paths.filter((path) => path.startsWith(join(home, '.t3')))).toEqual([]);
        expect(plan.conflicts).toEqual([]);
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
