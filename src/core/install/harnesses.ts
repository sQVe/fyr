import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { findCodexInstructions } from './codex.ts';
import { isFolder, listEntryNames } from './paths.ts';
import type { InstallConflict, SkippedHarness } from './plan.ts';

export interface InstallPaths {
  home: string;
  source: string;
  claudeHome: string;
  codexHome: string;
}

type RulesDelivery = { kind: 'links'; folder: string } | { kind: 'block'; file: string };

export interface Harness {
  name: string;
  folder: string;
  skillsFolder: string;
  rules: RulesDelivery;
}

interface HarnessDiscovery {
  installed: Harness[];
  skipped: SkippedHarness[];
  conflicts: InstallConflict[];
}

const isAccountFolderName = (entry: string, name: string): boolean => {
  const isNamedAccount = entry.startsWith(`${name}_`) && entry.length > name.length + 1;

  return entry === name || isNamedAccount;
};

// Each account of a harness has its own folder beside the default one, such as `~/.claude_work`.
const listAccountFolders = (home: string, name: string, configured: string): string[] => {
  const found = listEntryNames(home)
    .filter((entry) => isAccountFolderName(entry, name))
    .toSorted()
    .map((entry) => join(home, entry))
    .filter((folder) => isFolder(folder));

  return [...new Set([configured, ...found])];
};

const listHarnesses = (paths: InstallPaths): Harness[] => {
  const sharedSkillsFolder = join(paths.home, '.agents/skills');

  const claudeHarnesses = listAccountFolders(paths.home, '.claude', paths.claudeHome).map(
    (folder): Harness => ({
      name: 'Claude Code',
      folder,
      skillsFolder: join(folder, 'skills'),
      rules: { kind: 'links', folder: join(folder, 'rules') },
    }),
  );

  const codexHarnesses = listAccountFolders(paths.home, '.codex', paths.codexHome).map(
    (folder): Harness => ({
      name: 'Codex',
      folder,
      skillsFolder: sharedSkillsFolder,
      rules: { kind: 'block', file: findCodexInstructions(folder) },
    }),
  );

  const antigravityFolder = join(paths.home, '.gemini/config');

  return [
    ...claudeHarnesses,
    ...codexHarnesses,
    {
      name: 'Pi',
      folder: join(paths.home, '.pi/agent'),
      skillsFolder: sharedSkillsFolder,
      rules: { kind: 'block', file: join(paths.home, '.pi/agent/AGENTS.md') },
    },
    // Antigravity reads `.agents/skills` only inside a workspace, so it needs its own folders.
    {
      name: 'Antigravity',
      folder: antigravityFolder,
      skillsFolder: join(antigravityFolder, 'skills'),
      rules: { kind: 'links', folder: join(antigravityFolder, 'rules') },
    },
  ];
};

export const discoverHarnesses = (paths: InstallPaths): HarnessDiscovery => {
  const harnesses = listHarnesses(paths);
  const present = harnesses.filter((harness) => existsSync(harness.folder));
  const installed = present.filter((harness) => isFolder(harness.folder));

  const skipped = harnesses
    .filter((harness) => !present.includes(harness))
    .map((harness) => ({ harness: harness.name, folder: harness.folder }));

  const conflicts = present
    .filter((harness) => !installed.includes(harness))
    .map((harness) => ({ path: harness.folder, reason: 'a file where fyr needs a folder' }));

  return { installed, skipped, conflicts };
};
