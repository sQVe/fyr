import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { applyInstall } from './apply.ts';
import {
  commandLinkFor,
  expectedBlock,
  makeHome,
  makeSource,
  pathsFor,
} from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

describe('planInstall', () => {
  it.effect('plans an update with both line counts when the block in a file is stale', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      const file = '# Mine\n\n<!-- fyr:start -->\nold\n<!-- fyr:end -->\nTail\n';
      writeFileSync(join(home, '.codex/AGENTS.md'), file);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
        {
          kind: 'writeBlock',
          path: join(home, '.codex/AGENTS.md'),
          destination: join(home, '.codex/AGENTS.md'),
          text: `# Mine\n\n${expectedBlock}\nTail\n`,
          previousText: file,
          previousLineCount: 3,
          lineCount: 5,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    ['missing', '<!-- fyr:start -->\nno end\n', 'missing a fyr start or end marker'],
    [
      'repeated',
      '<!-- fyr:start -->\n<!-- fyr:start -->\n<!-- fyr:end -->\n',
      'repeated fyr start or end markers',
    ],
    [
      'reversed',
      '<!-- fyr:end -->\n<!-- fyr:start -->\n',
      'the fyr end marker comes before the start marker',
    ],
  ] as const)(
    'reports a conflict for an instructions file with %s fyr markers',
    ([_name, text, reason]) =>
      Effect.gen(function* () {
        const source = makeSource();
        const home = makeHome(['.codex']);
        const path = join(home, '.codex/AGENTS.md');
        writeFileSync(path, text);

        const plan = yield* planInstall(pathsFor(home, source));

        expect(plan.conflicts).toEqual([{ path, reason }]);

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
          commandLinkFor(home, source),
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with unusual home folders', () => {
  it.effect('reports a conflict when an instructions file is a folder', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex/AGENTS.md']);

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: join(home, '.codex/AGENTS.md'), reason: 'a folder where fyr needs a file' },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict when an instructions file is a link to nothing', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      symlinkSync(join(home, 'dotfiles/AGENTS.md'), join(home, '.codex/AGENTS.md'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.codex/AGENTS.md'),
          reason: `a link to ${join(home, 'dotfiles/AGENTS.md')}, which does not exist`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(['<!-- fyr:start -->', '<!-- fyr:end -->'])(
    'reports a conflict for a rule that holds %s',
    (marker) =>
      Effect.gen(function* () {
        const source = makeSource();
        const home = makeHome(['.codex']);
        writeFileSync(join(source, 'rules/markers.md'), `Write \`${marker}\` here.\n`);

        const plan = yield* planInstall(pathsFor(home, source));

        expect(plan.conflicts).toEqual([
          {
            path: join(source, 'rules/markers.md'),
            reason: 'holds a fyr marker, which would break the block',
          },
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('allows a rule that holds a fyr marker when no harness gets a block', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.claude']);
      writeFileSync(join(source, 'rules/markers.md'), 'Write `<!-- fyr:end -->` last.\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('refuses to render a rule file with invalid UTF-8 bytes', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      const path = join(source, 'rules/writing.md');
      writeFileSync(path, Buffer.from([0xff, 0x0a]));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path, reason: 'not valid UTF-8, so fyr cannot copy it into the rules block' },
      ]);

      expect(plan.actions.map((action) => action.path)).toEqual([
        join(home, '.agents/skills/brainstorm'),
        join(home, '.agents/skills/tdd'),
        join(home, '.local/bin/fyr'),
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports instruction and rule marker conflicts alongside an invalid UTF-8 rule', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      const instructionsPath = join(home, '.codex/AGENTS.md');
      const invalidRulePath = join(source, 'rules/coding.md');
      const markerRulePath = join(source, 'rules/writing.md');
      writeFileSync(instructionsPath, '<!-- fyr:end -->\n<!-- fyr:start -->\n');
      writeFileSync(invalidRulePath, Buffer.from([0xff]));
      writeFileSync(markerRulePath, '<!-- fyr:end -->\n');

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path: instructionsPath, reason: 'the fyr end marker comes before the start marker' },
        {
          path: invalidRulePath,
          reason: 'not valid UTF-8, so fyr cannot copy it into the rules block',
        },
        { path: markerRulePath, reason: 'holds a fyr marker, which would break the block' },
      ]);

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect('reports a conflict for an instructions file that links into the source', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);
      symlinkSync(join(source, 'rules/writing.md'), join(home, '.codex/AGENTS.md'));

      const plan = yield* planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(home, '.codex/AGENTS.md'),
          reason: `a link into the fyr source at ${join(source, 'rules/writing.md')}`,
        },
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(['AGENTS.md', 'AGENTS.override.md'])(
    'reports a conflict when %s is not valid UTF-8',
    (name) =>
      Effect.gen(function* () {
        const source = makeSource();
        const home = makeHome(['.codex']);
        const path = join(home, '.codex', name);
        writeFileSync(path, Buffer.from([0x4d, 0x69, 0xff, 0xfe, 0x0a]));

        const plan = yield* planInstall(pathsFor(home, source));

        expect(plan.conflicts).toEqual([
          { path, reason: 'not valid UTF-8, so fyr cannot keep its other text byte for byte' },
        ]);

        expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with folders that share one real location', () => {
  it.effect('writes the block once when Codex and Pi load the same instructions file', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.pi/agent']);
      symlinkSync(join(home, '.pi/agent'), join(home, '.codex'));
      const paths = pathsFor(home, source);

      const plan = yield* planInstall(paths);

      yield* applyInstall(plan);

      const blockWrites = plan.actions.filter((action) => action.kind === 'writeBlock');
      const next = yield* planInstall(paths);

      expect({
        blockWritePaths: blockWrites.map((action) => action.path),
        next: next.actions,
      }).toEqual({ blockWritePaths: [join(home, '.codex/AGENTS.md')], next: [] });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe('planInstall with rules that carry always-on frontmatter', () => {
  it.effect('writes the rules into the Codex block without their frontmatter', () =>
    Effect.gen(function* () {
      const source = makeSource();
      const home = makeHome(['.codex']);

      writeFileSync(
        join(source, 'rules', 'coding.md'),
        '---\ntrigger: always_on\n---\n\n# Coding\n',
      );

      yield* applyInstall(yield* planInstall(pathsFor(home, source)));

      expect(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8')).toBe(`${expectedBlock}\n`);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
