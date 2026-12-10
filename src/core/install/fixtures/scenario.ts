import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import type { InstallPaths } from '../install.ts';
import type { InstallAction } from '../plan.ts';

export const makeFolder = (): string => makeTemporaryFolder('fyr-install-');

export const makeSource = (): string => {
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

export const makeHome = (harnessFolders: string[]): string => {
  const home = makeFolder();

  for (const folder of harnessFolders) {
    mkdirSync(join(home, folder), { recursive: true });
  }

  return home;
};

export const pathsFor = (home: string, source: string): InstallPaths => {
  return { home, source, claudeHome: join(home, '.claude'), codexHome: join(home, '.codex') };
};

export const commandLinkFor = (home: string, source: string): InstallAction => ({
  kind: 'link',
  path: join(home, '.local/bin/fyr'),
  target: join(source, 'src/cli.ts'),
});

export const allHarnesses = ['.claude', '.codex', '.pi/agent', '.gemini/config'];

export const expectedBlock = '<!-- fyr:start -->\n# Coding\n\n# Writing\n<!-- fyr:end -->';

export const captureError = (action: () => void): unknown => {
  try {
    action();
  } catch (error) {
    return error;
  }

  return undefined;
};
