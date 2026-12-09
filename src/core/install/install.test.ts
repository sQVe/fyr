import {
  chmodSync,
  linkSync,
  lstatSync,
  readdirSync,
  statSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'vitest';

import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { applyInstall, describePlan, planInstall } from './install.ts';
import type { InstallPaths } from './install.ts';

const captureError = (action: () => void): unknown => {
  try {
    action();
  } catch (error) {
    return error;
  }

  return undefined;
};

const makeFolder = (): string => makeTemporaryFolder('fyr-install-');

const makeSource = (): string => {
  const source = makeFolder();

  for (const skill of ['brainstorm', 'tdd']) {
    mkdirSync(join(source, 'skills', skill), { recursive: true });
    writeFileSync(join(source, 'skills', skill, 'SKILL.md'), `# ${skill}\n`);
  }

  mkdirSync(join(source, 'rules'));
  writeFileSync(join(source, 'rules', 'writing.md'), '# Writing\n');
  writeFileSync(join(source, 'rules', 'coding.md'), '# Coding\n');
  writeFileSync(join(source, 'rules', 'README.txt'), 'Not a rule.\n');
  writeFileSync(join(source, 'skills', 'README.md'), 'Not a skill.\n');

  return source;
};

const makeHome = (harnessFolders: string[]): string => {
  const home = makeFolder();

  for (const folder of harnessFolders) {
    mkdirSync(join(home, folder), { recursive: true });
  }

  return home;
};

const pathsFor = (home: string, source: string): InstallPaths => {
  return { home, source, claudeHome: join(home, '.claude'), codexHome: join(home, '.codex') };
};

const commandLinkFor = (home: string, source: string) => ({
  kind: 'link',
  path: join(home, '.local/bin/fyr'),
  target: join(source, 'src/cli.ts'),
});

const isRoot = process.getuid?.() === 0;

const allHarnesses = ['.claude', '.codex', '.pi/agent'];

const expectedBlock = '<!-- fyr:start -->\n# Coding\n\n# Writing\n<!-- fyr:end -->';

describe('planInstall', () => {
  test('links each skill and rule into Claude Code and skips harnesses without a folder', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);

    const plan = planInstall(pathsFor(home, source));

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
      ],
    });
  });

  test('links skills once into the folder Codex and Pi share and writes a block for each', () => {
    const source = makeSource();
    const home = makeHome(['.codex', '.pi/agent']);

    const plan = planInstall(pathsFor(home, source));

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

  test('plans an update with both line counts when the block in a file is stale', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const file = '# Mine\n\n<!-- fyr:start -->\nold\n<!-- fyr:end -->\nTail\n';
    writeFileSync(join(home, '.codex/AGENTS.md'), file);

    const plan = planInstall(pathsFor(home, source));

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
  });

  test('plans nothing when every link and block is current', () => {
    const source = makeSource();
    const home = makeHome(allHarnesses);

    applyInstall(planInstall(pathsFor(home, source)));

    expect(planInstall(pathsFor(home, source))).toEqual({
      actions: [],
      conflicts: [],
      skipped: [],
    });
  });

  test('links the fyr command into ~/.local/bin even when no harness exists', () => {
    const source = makeSource();
    const home = makeHome([]);

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions).toEqual([
      { kind: 'link', path: join(home, '.local/bin/fyr'), target: join(source, 'src/cli.ts') },
    ]);
  });

  test('reports a fyr command in ~/.local/bin that fyr does not own as a conflict', () => {
    const source = makeSource();
    const home = makeHome(['.local/bin']);
    writeFileSync(join(home, '.local/bin/fyr'), '#!/bin/sh\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.local/bin/fyr'), reason: 'a file that fyr does not own' },
    ]);
  });

  test('reports a fyr command that links outside the source src folder as a conflict', () => {
    const source = makeSource();
    const home = makeHome(['.local/bin']);
    symlinkSync(join(source, 'skills/tdd'), join(home, '.local/bin/fyr'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.local/bin/fyr'), reason: `a link to ${join(source, 'skills/tdd')}` },
    ]);
  });

  test('reports ~/.local/bin as a conflict when it is a file', () => {
    const source = makeSource();
    const home = makeHome(['.local']);
    writeFileSync(join(home, '.local/bin'), '');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.local/bin'), reason: 'a file where fyr needs a folder' },
    ]);
  });

  test('relinks a link into the source that points at the wrong skill', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(join(source, 'skills/brainstorm'), join(home, '.claude/skills/tdd'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions).toContainEqual({
      kind: 'relink',
      path: join(home, '.claude/skills/tdd'),
      target: join(source, 'skills/tdd'),
      previousTarget: join(source, 'skills/brainstorm'),
    });
  });

  test('removes links into the source whose skill or rule is gone and keeps everything else', () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills/own-skill'), { recursive: true });
    mkdirSync(join(home, '.claude/rules'));
    symlinkSync(join(source, 'skills/retired'), join(home, '.claude/skills/retired'));
    symlinkSync(join(source, 'rules/old.md'), join(home, '.claude/rules/old.md'));
    symlinkSync(join(other, 'skills/elsewhere'), join(home, '.claude/skills/elsewhere'));
    writeFileSync(join(home, '.claude/rules/mine.md'), '# Mine\n');

    const plan = planInstall(pathsFor(home, source));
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

  test('reports a conflict for each path fyr does not own where a link must go', () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills/tdd'), { recursive: true });
    symlinkSync(join(other, 'brainstorm'), join(home, '.claude/skills/brainstorm'));
    mkdirSync(join(home, '.claude/rules'));
    writeFileSync(join(home, '.claude/rules/coding.md'), '# Mine\n');

    const plan = planInstall(pathsFor(home, source));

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

  test.each([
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
  ])('reports a conflict for an instructions file with %s fyr markers', (_name, text, reason) => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    writeFileSync(path, text);

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([{ path, reason }]);

    expect(plan.actions).toEqual([
      {
        kind: 'link',
        path: join(home, '.agents/skills/brainstorm'),
        target: join(source, 'skills/brainstorm'),
      },
      { kind: 'link', path: join(home, '.agents/skills/tdd'), target: join(source, 'skills/tdd') },
      commandLinkFor(home, source),
    ]);
  });
});

describe('planInstall for Codex', () => {
  test('uses the Codex home folder it is given', () => {
    const source = makeSource();
    const home = makeHome(['profiles/codex']);
    const codexHome = join(home, 'profiles/codex');

    const plan = planInstall({ home, source, claudeHome: join(home, '.claude'), codexHome });

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({ path: join(codexHome, 'AGENTS.md') }),
    ]);

    expect(plan.skipped.map((skipped) => skipped.harness)).toEqual(['Claude Code', 'Pi']);
  });

  test('skips Codex when its home folder does not exist', () => {
    const source = makeSource();
    const home = makeHome([]);
    const codexHome = join(home, 'missing-codex');

    const plan = planInstall({ home, source, claudeHome: join(home, '.claude'), codexHome });

    expect(plan.skipped).toContainEqual({ harness: 'Codex', folder: codexHome });
    expect(plan.actions).toEqual([commandLinkFor(home, source)]);
  });

  test('writes the block into a non-empty AGENTS.override.md, which Codex reads first', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.override.md'), '# Override\n');
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Base\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({
        path: join(home, '.codex/AGENTS.override.md'),
        text: `${expectedBlock}\n\n# Override\n`,
      }),
    ]);
  });

  test('writes the block into AGENTS.md when AGENTS.override.md holds only whitespace', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.override.md'), ' \n\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({ path: join(home, '.codex/AGENTS.md') }),
    ]);
  });
});

describe('planInstall for more than one account', () => {
  test('installs into every Claude Code and Codex account folder beside the default one', () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.claude_work', '.codex', '.codex_work']);
    writeFileSync(join(home, '.claude.json'), '{}\n');

    const plan = planInstall(pathsFor(home, source));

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
  });

  test('installs into the configured homes and the account folders it finds', () => {
    const source = makeSource();
    const home = makeHome(['.claude', 'profiles/claude', 'profiles/codex', '.codex_work']);

    const plan = planInstall({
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
  });

  test('ignores a file named like an account folder and leaves entries it does not own', () => {
    const source = makeSource();
    const home = makeHome(['.claude_work/skills/synced']);
    writeFileSync(join(home, '.claude_notes'), 'Not an account.\n');
    writeFileSync(join(home, '.codex_backup'), 'Not an account.\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.map((action) => action.path)).toEqual([
      join(home, '.claude_work/skills/brainstorm'),
      join(home, '.claude_work/skills/tdd'),
      join(home, '.claude_work/rules/coding.md'),
      join(home, '.claude_work/rules/writing.md'),
      join(home, '.local/bin/fyr'),
    ]);

    expect(plan.conflicts).toEqual([]);
  });
});

describe('planInstall for more than one account, edge cases', () => {
  test('skips a folder with an empty account name', () => {
    const source = makeSource();
    const home = makeHome(['.claude_', '.codex_']);

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions).toEqual([commandLinkFor(home, source)]);
  });

  test('writes the block into a non-empty AGENTS.override.md in a found Codex account', () => {
    const source = makeSource();
    const home = makeHome(['.codex_work']);
    writeFileSync(join(home, '.codex_work/AGENTS.override.md'), '# Override\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([
      expect.objectContaining({ path: join(home, '.codex_work/AGENTS.override.md') }),
    ]);
  });
});

describe('planInstall with unusual home folders', () => {
  test('links skills once when the Claude Code skills folder links to the shared folder', () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex', '.agents/skills']);
    symlinkSync(join(home, '.agents/skills'), join(home, '.claude/skills'));

    applyInstall(planInstall(pathsFor(home, source)));

    expect(readlinkSync(join(home, '.agents/skills/tdd'))).toBe(join(source, 'skills/tdd'));
    expect(planInstall(pathsFor(home, source)).actions).toEqual([]);
  });

  test('reports a conflict when a skills folder is a file', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    writeFileSync(join(home, '.claude/skills'), 'Not a folder.\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.claude/skills'), reason: 'a file where fyr needs a folder' },
    ]);
  });

  test('reports a conflict when a rules folder is a link to nothing', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    symlinkSync(join(home, 'gone'), join(home, '.claude/rules'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.claude/rules'),
        reason: `a link to ${join(home, 'gone')}, which does not exist`,
      },
    ]);
  });

  test('reports a conflict when an instructions file is a folder', () => {
    const source = makeSource();
    const home = makeHome(['.codex/AGENTS.md']);

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.codex/AGENTS.md'), reason: 'a folder where fyr needs a file' },
    ]);
  });

  test('reports a conflict when an instructions file is a link to nothing', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    symlinkSync(join(home, 'dotfiles/AGENTS.md'), join(home, '.codex/AGENTS.md'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.codex/AGENTS.md'),
        reason: `a link to ${join(home, 'dotfiles/AGENTS.md')}, which does not exist`,
      },
    ]);
  });

  test.each(['<!-- fyr:start -->', '<!-- fyr:end -->'])(
    'reports a conflict for a rule that holds %s',
    (marker) => {
      const source = makeSource();
      const home = makeHome(['.codex']);
      writeFileSync(join(source, 'rules/markers.md'), `Write \`${marker}\` here.\n`);

      const plan = planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        {
          path: join(source, 'rules/markers.md'),
          reason: 'holds a fyr marker, which would break the block',
        },
      ]);
    },
  );

  test('allows a rule that holds a fyr marker when no harness gets a block', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    writeFileSync(join(source, 'rules/markers.md'), 'Write `<!-- fyr:end -->` last.\n');

    expect(planInstall(pathsFor(home, source)).conflicts).toEqual([]);
  });

  test('refuses to render a rule file with invalid UTF-8 bytes', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const path = join(source, 'rules/writing.md');
    writeFileSync(path, Buffer.from([0xff, 0x0a]));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path, reason: 'not valid UTF-8, so fyr cannot copy it into the rules block' },
    ]);

    expect(plan.actions.map((action) => action.path)).toEqual([
      join(home, '.agents/skills/brainstorm'),
      join(home, '.agents/skills/tdd'),
      join(home, '.local/bin/fyr'),
    ]);
  });

  test('reports instruction and rule marker conflicts alongside an invalid UTF-8 rule', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const instructionsPath = join(home, '.codex/AGENTS.md');
    const invalidRulePath = join(source, 'rules/coding.md');
    const markerRulePath = join(source, 'rules/writing.md');
    writeFileSync(instructionsPath, '<!-- fyr:end -->\n<!-- fyr:start -->\n');
    writeFileSync(invalidRulePath, Buffer.from([0xff]));
    writeFileSync(markerRulePath, '<!-- fyr:end -->\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: instructionsPath, reason: 'the fyr end marker comes before the start marker' },
      {
        path: invalidRulePath,
        reason: 'not valid UTF-8, so fyr cannot copy it into the rules block',
      },
      { path: markerRulePath, reason: 'holds a fyr marker, which would break the block' },
    ]);

    expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([]);
  });

  test('reports a conflict for an instructions file that links into the source', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    symlinkSync(join(source, 'rules/writing.md'), join(home, '.codex/AGENTS.md'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.codex/AGENTS.md'),
        reason: `a link into the fyr source at ${join(source, 'rules/writing.md')}`,
      },
    ]);
  });

  test.each(['AGENTS.md', 'AGENTS.override.md'])(
    'reports a conflict when %s is not valid UTF-8',
    (name) => {
      const source = makeSource();
      const home = makeHome(['.codex']);
      const path = join(home, '.codex', name);
      writeFileSync(path, Buffer.from([0x4d, 0x69, 0xff, 0xfe, 0x0a]));

      const plan = planInstall(pathsFor(home, source));

      expect(plan.conflicts).toEqual([
        { path, reason: 'not valid UTF-8, so fyr cannot keep its other text byte for byte' },
      ]);

      expect(plan.actions.filter((action) => action.kind === 'writeBlock')).toEqual([]);
    },
  );

  test('judges a relative link from the real folder that holds it', () => {
    const source = makeSource();
    const home = makeHome(['.claude', 'real/deep/skills']);
    const realFolder = join(home, 'real/deep/skills');
    symlinkSync(realFolder, join(home, '.claude/skills'));
    symlinkSync(relative(realFolder, join(source, 'skills/tdd')), join(realFolder, 'tdd'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([]);

    expect(plan.actions.map((action) => action.path)).not.toContain(
      join(home, '.claude/skills/tdd'),
    );
  });

  test('keeps a link into a sibling folder whose name starts like the source folder', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(`${join(source, 'skills')}-old/x`, join(home, '.claude/skills/x'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
  });
});

describe('planInstall with links and folders that mislead', () => {
  test('keeps a link whose written path passes through the source but leaves it on disk', () => {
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

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
  });

  test.each([
    [
      'a relative path',
      (source: string, folder: string) => relative(folder, join(source, 'skills/gone')),
    ],
    ['a path with ..', (source: string) => `${join(source, 'skills/x')}/../gone`],
  ])('keeps a link to nothing that holds %s', (_description, makeTarget) => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const folder = join(home, '.claude/skills');
    symlinkSync(makeTarget(source, folder), join(folder, 'gone'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.actions.filter((action) => action.kind === 'remove')).toEqual([]);
  });

  test.skipIf(isRoot)(
    'throws an error it cannot read past instead of calling it a link loop',
    () => {
      const source = makeSource();
      const home = makeHome(['.claude']);
      chmodSync(join(home, '.claude'), 0o000);

      expect(captureError(() => planInstall(pathsFor(home, source)))).toMatchObject({
        code: 'EACCES',
      });
    },
  );

  test('reports a conflict when the Claude Code rules folder is the skills folder', () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    symlinkSync(join(home, '.claude/skills'), join(home, '.claude/rules'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.claude/rules'),
        reason: `the same folder as ${join(home, '.claude/skills')}, which needs other links`,
      },
    ]);
  });

  test('reports a conflict when the Codex home is a file', () => {
    const source = makeSource();
    const home = makeHome([]);
    writeFileSync(join(home, 'codex-home'), 'Not a folder.\n');

    const plan = planInstall({
      home,
      source,
      claudeHome: join(home, '.claude'),
      codexHome: join(home, 'codex-home'),
    });

    expect(plan.conflicts).toEqual([
      { path: join(home, 'codex-home'), reason: 'a file where fyr needs a folder' },
    ]);

    expect(plan.actions).toEqual([commandLinkFor(home, source)]);
  });

  test('reports a conflict when a parent of the shared skills folder is a file', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.agents'), 'Not a folder.\n');

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.agents/skills'),
        reason: `${join(home, '.agents')} is a file where fyr needs a folder`,
      },
    ]);
  });

  test('reports a conflict when a folder is a link that loops', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    symlinkSync(join(home, '.claude/rules'), join(home, '.claude/rules'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      { path: join(home, '.claude/rules'), reason: 'a link that loops' },
    ]);
  });

  test('reports a conflict for an AGENTS.override.md that is a folder', () => {
    const source = makeSource();
    const home = makeHome(['.codex/AGENTS.override.md']);

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.codex/AGENTS.override.md'),
        reason: 'a folder where fyr needs a file',
      },
    ]);
  });

  test('reports a conflict for an AGENTS.override.md that links to nothing', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    symlinkSync(join(home, 'gone.md'), join(home, '.codex/AGENTS.override.md'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.codex/AGENTS.override.md'),
        reason: `a link to ${join(home, 'gone.md')}, which does not exist`,
      },
    ]);
  });
});

describe('planInstall with folders that share one real location', () => {
  test('reports a conflict when a parent of the shared skills folder links to nothing', () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, 'missing'), join(home, '.agents'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.agents/skills'),
        reason: `${join(home, '.agents')} is a link to ${join(home, 'missing')}, which does not exist`,
      },
    ]);
  });

  test('reports a conflict when a parent of the shared skills folder is a link that loops', () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, '.agents'), join(home, '.agents'));

    const plan = planInstall(pathsFor(home, source));

    expect(plan.conflicts).toEqual([
      {
        path: join(home, '.agents/skills'),
        reason: `${join(home, '.agents')} is a link that loops`,
      },
    ]);
  });

  test('links skills once when the shared folder will be made inside the Claude Code folder', () => {
    const source = makeSource();
    const home = makeHome(['.claude', '.codex']);
    symlinkSync(join(home, '.claude'), join(home, '.agents'));

    applyInstall(planInstall(pathsFor(home, source)));

    expect(planInstall(pathsFor(home, source))).toMatchObject({ actions: [], conflicts: [] });
  });

  test('writes the block once when Codex and Pi load the same instructions file', () => {
    const source = makeSource();
    const home = makeHome(['.pi/agent']);
    symlinkSync(join(home, '.pi/agent'), join(home, '.codex'));
    const paths = pathsFor(home, source);

    const plan = planInstall(paths);
    applyInstall(plan);
    const blockWrites = plan.actions.filter((action) => action.kind === 'writeBlock');

    expect({
      blockWritePaths: blockWrites.map((action) => action.path),
      next: planInstall(paths).actions,
    }).toEqual({ blockWritePaths: [join(home, '.codex/AGENTS.md')], next: [] });
  });
});

describe('applyInstall when files change after the plan', () => {
  test('refuses to write a block when the planned file disappears', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    writeFileSync(path, '# Mine\n');
    const plan = planInstall(pathsFor(home, source));
    unlinkSync(path);

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(lstatSync(path, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(join(home, '.agents'), { throwIfNoEntry: false })).toBeUndefined();
  });

  test.each([
    ['a missing file', undefined],
    ['a file with the same decoded text', '\uFFFD\n'],
  ] as const)('refuses invalid UTF-8 bytes that replace %s after the plan', (_name, text) => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');

    if (text !== undefined) {
      writeFileSync(path, text);
    }

    const plan = planInstall(pathsFor(home, source));
    const bytes = Buffer.from([0xff, 0x0a]);
    writeFileSync(path, bytes);

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(readFileSync(path)).toEqual(bytes);
    expect(lstatSync(join(home, '.agents'), { throwIfNoEntry: false })).toBeUndefined();
  });

  test('refuses to write a block into a file that changed after the plan', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Mine\n');
    const plan = planInstall(pathsFor(home, source));
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Mine, edited\n');

    const path = join(home, '.codex/AGENTS.md');

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8')).toBe('# Mine, edited\n');

    expect(lstatSync(join(home, '.agents/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to remove a path that is no longer a link', () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    symlinkSync(join(source, 'skills/retired'), join(home, '.claude/skills/retired'));
    const plan = planInstall(pathsFor(home, source));
    unlinkSync(join(home, '.claude/skills/retired'));
    writeFileSync(join(home, '.claude/skills/retired'), 'Mine.\n');

    const path = join(home, '.claude/skills/retired');

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(readFileSync(join(home, '.claude/skills/retired'), 'utf8')).toBe('Mine.\n');

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to remove a link that disappeared after the plan', () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const path = join(home, '.claude/skills/retired');
    symlinkSync(join(source, 'skills/retired'), path);
    const plan = planInstall(pathsFor(home, source));
    unlinkSync(path);

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to make a link where an entry appeared after the plan', () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const path = join(home, '.claude/skills/tdd');
    const plan = planInstall(pathsFor(home, source));
    mkdirSync(path);

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to remove a link that points somewhere else after the plan', () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.claude/skills']);
    const path = join(home, '.claude/skills/retired');
    symlinkSync(join(source, 'skills/retired'), path);
    const plan = planInstall(pathsFor(home, source));
    unlinkSync(path);
    symlinkSync(other, path);

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(readlinkSync(path)).toBe(other);
  });

  test('refuses to write a block when its link points at another file after the plan', () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    writeFileSync(join(other, 'planned.md'), '# Mine\n');
    writeFileSync(join(other, 'swapped.md'), '# Mine\n');
    symlinkSync(join(other, 'planned.md'), path);
    const plan = planInstall(pathsFor(home, source));
    unlinkSync(path);
    symlinkSync(join(other, 'swapped.md'), path);

    expect(
      captureError(() => {
        applyInstall(plan);
      }),
    ).toEqual(new Error(`${path} changed after the plan; run fyr install again`));

    expect(readFileSync(join(other, 'swapped.md'), 'utf8')).toBe('# Mine\n');
  });

  test('leaves a file alone that a link at an old temporary path points at', () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    const planted = `${path}.fyr-install-${process.pid}`;
    writeFileSync(path, '# Mine\n');
    writeFileSync(join(other, 'victim.md'), 'Keep me.\n');
    symlinkSync(join(other, 'victim.md'), planted);

    applyInstall(planInstall(pathsFor(home, source)));
    const entries = readdirSync(join(home, '.codex')).toSorted();

    expect({
      victim: readFileSync(join(other, 'victim.md'), 'utf8'),
      planted: readlinkSync(planted),
      entries,
    }).toEqual({
      victim: 'Keep me.\n',
      planted: join(other, 'victim.md'),
      entries: ['AGENTS.md', `AGENTS.md.fyr-install-${String(process.pid)}`],
    });
  });

  test('keeps the mode of an instructions file it rewrites', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Mine\n');
    chmodSync(join(home, '.codex/AGENTS.md'), 0o600);

    applyInstall(planInstall(pathsFor(home, source)));

    expect(statSync(join(home, '.codex/AGENTS.md')).mode & 0o777).toBe(0o600);
  });

  test('leaves a source rule alone when an instructions file is a hard link to it', () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    linkSync(join(source, 'rules/writing.md'), join(home, '.codex/AGENTS.md'));

    applyInstall(planInstall(pathsFor(home, source)));

    expect(readFileSync(join(source, 'rules/writing.md'), 'utf8')).toBe('# Writing\n');
  });
});

describe('applyInstall', () => {
  test('makes the planned links and keeps the text outside the markers', () => {
    const source = makeSource();
    const home = makeHome(allHarnesses);

    writeFileSync(
      join(home, '.codex/AGENTS.md'),
      'Mine  \n\n<!-- fyr:start -->\nx\n<!-- fyr:end -->\n',
    );

    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(join(source, 'skills/gone'), join(home, '.claude/skills/gone'));

    applyInstall(planInstall(pathsFor(home, source)));

    expect(readlinkSync(join(home, '.claude/skills/tdd'))).toBe(join(source, 'skills/tdd'));

    expect(readlinkSync(join(home, '.claude/rules/coding.md'))).toBe(
      join(source, 'rules/coding.md'),
    );

    expect(readlinkSync(join(home, '.agents/skills/tdd'))).toBe(join(source, 'skills/tdd'));
    expect(() => lstatSync(join(home, '.claude/skills/gone'))).toThrow(/ENOENT/);

    expect(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8')).toBe(
      `Mine  \n\n${expectedBlock}\n`,
    );
  });

  test('replaces a stale link with the right one', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(join(source, 'skills/brainstorm'), join(home, '.claude/skills/tdd'));

    applyInstall(planInstall(pathsFor(home, source)));

    expect(readlinkSync(join(home, '.claude/skills/tdd'))).toBe(join(source, 'skills/tdd'));
  });

  test('writes through a linked instructions file and keeps the link', () => {
    const source = makeSource();
    const dotfiles = makeFolder();
    const home = makeHome(['.pi/agent']);
    writeFileSync(join(dotfiles, 'AGENTS.md'), '# Mine\n');
    symlinkSync(join(dotfiles, 'AGENTS.md'), join(home, '.pi/agent/AGENTS.md'));

    applyInstall(planInstall(pathsFor(home, source)));

    expect(readlinkSync(join(home, '.pi/agent/AGENTS.md'))).toBe(join(dotfiles, 'AGENTS.md'));
    expect(readFileSync(join(dotfiles, 'AGENTS.md'), 'utf8')).toBe(`${expectedBlock}\n\n# Mine\n`);
  });

  test('refuses a plan with conflicts and writes nothing', () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills/tdd'), { recursive: true });

    const plan = planInstall(pathsFor(home, source));

    expect(() => {
      applyInstall(plan);
    }).toThrow(/conflicts/);

    expect(() => lstatSync(join(home, '.claude/skills/brainstorm'))).toThrow(/ENOENT/);
  });
});

describe('describePlan', () => {
  test('names each action and conflict with paths under the home folder shortened', () => {
    const home = '/home/me';

    const text = describePlan(
      {
        actions: [
          { kind: 'link', path: '/home/me/.claude/skills/tdd', target: '/src/skills/tdd' },
          {
            kind: 'relink',
            path: '/home/me/.claude/skills/pr',
            target: '/src/skills/pr',
            previousTarget: '/src/skills/old-pr',
          },
          {
            kind: 'remove',
            path: '/home/me/.claude/skills/old',
            previousTarget: '/src/skills/old',
          },
          {
            kind: 'writeBlock',
            path: '/home/me/.codex/AGENTS.md',
            destination: '/home/me/.codex/AGENTS.md',
            text: '',
            previousText: undefined,
            previousLineCount: undefined,
            lineCount: 9,
          },
          {
            kind: 'writeBlock',
            path: '/home/me/.pi/agent/AGENTS.md',
            destination: '/home/me/.pi/agent/AGENTS.md',
            text: '',
            previousText: '',
            previousLineCount: 7,
            lineCount: 9,
          },
        ],
        conflicts: [
          { path: '/home/me/.claude/rules/x.md', reason: 'a file that fyr does not own' },
        ],
        skipped: [{ harness: 'Pi', folder: '/home/me/.pi/agent' }],
      },
      home,
    );

    expect(text).toBe(
      [
        'Skip Pi: ~/.pi/agent does not exist',
        'link ~/.claude/skills/tdd to /src/skills/tdd',
        'relink ~/.claude/skills/pr to /src/skills/pr',
        'remove ~/.claude/skills/old',
        'add block to ~/.codex/AGENTS.md (9 lines)',
        'update block in ~/.pi/agent/AGENTS.md (from 7 to 9 lines)',
        'conflict ~/.claude/rules/x.md: a file that fyr does not own',
        '',
      ].join('\n'),
    );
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

  test.each(states)('leaves nothing to do from %o', ({ folders, instructions, skillLink }) => {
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

    applyInstall(planInstall(pathsFor(home, source)));

    expect(planInstall(pathsFor(home, source)).actions).toEqual([]);
  });
});
