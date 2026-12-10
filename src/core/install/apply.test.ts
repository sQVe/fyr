import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { applyInstall } from './apply.ts';
import {
  allHarnesses,
  expectedBlock,
  makeFolder,
  makeHome,
  makeSource,
  pathsFor,
  runInstall,
  runInstallFailure,
} from './fixtures/scenario.ts';
import { InstallError, planInstall } from './install.ts';

describe('applyInstall when files change after the plan', () => {
  test('refuses to write a block when the planned file disappears', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    writeFileSync(path, '# Mine\n');
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    unlinkSync(path);

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(lstatSync(path, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(join(home, '.agents'), { throwIfNoEntry: false })).toBeUndefined();
  });

  test.each([
    ['a missing file', undefined],
    ['a file with the same decoded text', '\uFFFD\n'],
  ] as const)('refuses invalid UTF-8 bytes that replace %s after the plan', async (_name, text) => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');

    if (text !== undefined) {
      writeFileSync(path, text);
    }

    const plan = await runInstall(planInstall(pathsFor(home, source)));
    const bytes = Buffer.from([0xff, 0x0a]);
    writeFileSync(path, bytes);

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(readFileSync(path)).toEqual(bytes);
    expect(lstatSync(join(home, '.agents'), { throwIfNoEntry: false })).toBeUndefined();
  });

  test('refuses to write a block into a file that changed after the plan', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Mine\n');
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Mine, edited\n');

    const path = join(home, '.codex/AGENTS.md');

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(readFileSync(join(home, '.codex/AGENTS.md'), 'utf8')).toBe('# Mine, edited\n');

    expect(lstatSync(join(home, '.agents/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to remove a path that is no longer a link', async () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    symlinkSync(join(source, 'skills/retired'), join(home, '.claude/skills/retired'));
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    unlinkSync(join(home, '.claude/skills/retired'));
    writeFileSync(join(home, '.claude/skills/retired'), 'Mine.\n');

    const path = join(home, '.claude/skills/retired');

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(readFileSync(join(home, '.claude/skills/retired'), 'utf8')).toBe('Mine.\n');

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to remove a link that disappeared after the plan', async () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const path = join(home, '.claude/skills/retired');
    symlinkSync(join(source, 'skills/retired'), path);
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    unlinkSync(path);

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to make a link where an entry appeared after the plan', async () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const path = join(home, '.claude/skills/tdd');
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    mkdirSync(path);

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });

  test('refuses to remove a link that points somewhere else after the plan', async () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.claude/skills']);
    const path = join(home, '.claude/skills/retired');
    symlinkSync(join(source, 'skills/retired'), path);
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    unlinkSync(path);
    symlinkSync(other, path);

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(readlinkSync(path)).toBe(other);
  });

  test('refuses to write a block when its link points at another file after the plan', async () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    writeFileSync(join(other, 'planned.md'), '# Mine\n');
    writeFileSync(join(other, 'swapped.md'), '# Mine\n');
    symlinkSync(join(other, 'planned.md'), path);
    const plan = await runInstall(planInstall(pathsFor(home, source)));
    unlinkSync(path);
    symlinkSync(join(other, 'swapped.md'), path);

    expect(await runInstallFailure(applyInstall(plan))).toEqual(
      new InstallError({ message: `${path} changed after the plan; run fyr install again` }),
    );

    expect(readFileSync(join(other, 'swapped.md'), 'utf8')).toBe('# Mine\n');
  });

  test('leaves a file alone that a link at an old temporary path points at', async () => {
    const source = makeSource();
    const other = makeFolder();
    const home = makeHome(['.codex']);
    const path = join(home, '.codex/AGENTS.md');
    const planted = `${path}.fyr-install-${process.pid}`;
    writeFileSync(path, '# Mine\n');
    writeFileSync(join(other, 'victim.md'), 'Keep me.\n');
    symlinkSync(join(other, 'victim.md'), planted);

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));
    const entries = readdirSync(join(home, '.codex')).toSorted();

    expect({
      text: readFileSync(path, 'utf8'),
      victim: readFileSync(join(other, 'victim.md'), 'utf8'),
      planted: readlinkSync(planted),
      entries,
    }).toEqual({
      text: `${expectedBlock}\n\n# Mine\n`,
      victim: 'Keep me.\n',
      planted: join(other, 'victim.md'),
      entries: ['AGENTS.md', `AGENTS.md.fyr-install-${String(process.pid)}`],
    });
  });

  test('keeps the mode of an instructions file it rewrites', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    writeFileSync(join(home, '.codex/AGENTS.md'), '# Mine\n');
    chmodSync(join(home, '.codex/AGENTS.md'), 0o600);

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(statSync(join(home, '.codex/AGENTS.md')).mode & 0o777).toBe(0o600);
  });

  test('leaves a source rule alone when an instructions file is a hard link to it', async () => {
    const source = makeSource();
    const home = makeHome(['.codex']);
    linkSync(join(source, 'rules/writing.md'), join(home, '.codex/AGENTS.md'));

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(readFileSync(join(source, 'rules/writing.md'), 'utf8')).toBe('# Writing\n');
  });
});

describe('applyInstall', () => {
  test('makes the planned links and keeps the text outside the markers', async () => {
    const source = makeSource();
    const home = makeHome(allHarnesses);

    writeFileSync(
      join(home, '.codex/AGENTS.md'),
      'Mine  \n\n<!-- fyr:start -->\nx\n<!-- fyr:end -->\n',
    );

    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(join(source, 'skills/gone'), join(home, '.claude/skills/gone'));

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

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

  test('replaces a stale link with the right one', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills'));
    symlinkSync(join(source, 'skills/brainstorm'), join(home, '.claude/skills/tdd'));

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(readlinkSync(join(home, '.claude/skills/tdd'))).toBe(join(source, 'skills/tdd'));
  });

  test('writes through a linked instructions file and keeps the link', async () => {
    const source = makeSource();
    const dotfiles = makeFolder();
    const home = makeHome(['.pi/agent']);
    writeFileSync(join(dotfiles, 'AGENTS.md'), '# Mine\n');
    symlinkSync(join(dotfiles, 'AGENTS.md'), join(home, '.pi/agent/AGENTS.md'));

    await runInstall(applyInstall(await runInstall(planInstall(pathsFor(home, source)))));

    expect(readlinkSync(join(home, '.pi/agent/AGENTS.md'))).toBe(join(dotfiles, 'AGENTS.md'));
    expect(readFileSync(join(dotfiles, 'AGENTS.md'), 'utf8')).toBe(`${expectedBlock}\n\n# Mine\n`);
  });

  test('refuses a plan with conflicts and writes nothing', async () => {
    const source = makeSource();
    const home = makeHome(['.claude']);
    mkdirSync(join(home, '.claude/skills/tdd'), { recursive: true });

    const plan = await runInstall(planInstall(pathsFor(home, source)));
    const failure = await runInstallFailure(applyInstall(plan));

    expect(failure.message).toMatch(/conflicts/);
    expect(() => lstatSync(join(home, '.claude/skills/brainstorm'))).toThrow(/ENOENT/);
  });

  test('refuses and preserves an empty folder that replaces a stale link before apply', async () => {
    const source = makeSource();
    const home = makeHome(['.claude/skills']);
    const stale = join(home, '.claude/skills/gone');
    symlinkSync(join(source, 'skills/gone'), stale);

    const plan = await runInstall(planInstall(pathsFor(home, source)));
    unlinkSync(stale);
    mkdirSync(stale);

    const failure = await runInstallFailure(applyInstall(plan));

    const staleInfo = lstatSync(stale);

    expect(failure).toEqual(
      new InstallError({ message: `${stale} changed after the plan; run fyr install again` }),
    );

    expect(staleInfo.isDirectory()).toBe(true);

    expect(lstatSync(join(home, '.claude/skills/brainstorm'), { throwIfNoEntry: false })).toBe(
      undefined,
    );
  });
});
