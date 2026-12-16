import { join } from 'node:path';

import { Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { findCodexInstructions } from './codex.ts';
import { followPath, isFolder, listEntryNames } from './paths.ts';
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
const listAccountFolders = Effect.fn('listAccountFolders')(function* (
  home: string,
  name: string,
  configured: string,
): Effect.fn.Return<string[], PlatformError.PlatformError, FileSystem.FileSystem> {
  const entries = yield* listEntryNames(home);

  const candidates = entries
    .filter((entry) => isAccountFolderName(entry, name))
    .toSorted()
    .map((entry) => join(home, entry));

  const found = yield* Effect.filter(candidates, (folder) => isFolder(folder));

  return [...new Set([configured, ...found])];
});

// T3 Code gives each Antigravity instance its own profile. It links the skills from
// `~/.gemini/config/skills` into it, but not the rules.
const listT3AntigravityHarnesses = Effect.fn('listT3AntigravityHarnesses')(function* (
  home: string,
  skillsFolder: string,
): Effect.fn.Return<Harness[], PlatformError.PlatformError, FileSystem.FileSystem> {
  const profilesFolder = join(home, '.t3/userdata/providers/antigravity');
  const entries = yield* listEntryNames(profilesFolder);
  const candidates = entries.toSorted().map((entry) => join(profilesFolder, entry));
  const profiles = yield* Effect.filter(candidates, (folder) => isFolder(folder));

  return profiles.map((folder) => ({
    name: 'Antigravity in T3 Code',
    folder,
    skillsFolder,
    rules: { kind: 'links', folder: join(folder, 'config/rules') },
  }));
});

const listHarnesses = Effect.fn('listHarnesses')(function* (
  paths: InstallPaths,
): Effect.fn.Return<Harness[], PlatformError.PlatformError, FileSystem.FileSystem> {
  const sharedSkillsFolder = join(paths.home, '.agents/skills');
  const claudeFolders = yield* listAccountFolders(paths.home, '.claude', paths.claudeHome);

  const claudeHarnesses = claudeFolders.map((folder): Harness => ({
    name: 'Claude Code',
    folder,
    skillsFolder: join(folder, 'skills'),
    rules: { kind: 'links', folder: join(folder, 'rules') },
  }));

  const codexFolders = yield* listAccountFolders(paths.home, '.codex', paths.codexHome);

  const codexHarnesses = yield* Effect.forEach(codexFolders, (folder) =>
    findCodexInstructions(folder).pipe(
      Effect.map((file): Harness => ({
        name: 'Codex',
        folder,
        skillsFolder: sharedSkillsFolder,
        rules: { kind: 'block', file },
      })),
    ),
  );

  const antigravityFolder = join(paths.home, '.gemini/config');
  const antigravitySkillsFolder = join(antigravityFolder, 'skills');

  const t3AntigravityHarnesses = yield* listT3AntigravityHarnesses(
    paths.home,
    antigravitySkillsFolder,
  );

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
      skillsFolder: antigravitySkillsFolder,
      rules: { kind: 'links', folder: join(antigravityFolder, 'rules') },
    },
    ...t3AntigravityHarnesses,
  ];
});

export const discoverHarnesses = Effect.fn('discoverHarnesses')(function* (
  paths: InstallPaths,
): Effect.fn.Return<HarnessDiscovery, PlatformError.PlatformError, FileSystem.FileSystem> {
  const harnesses = yield* listHarnesses(paths);
  const installed: Harness[] = [];
  const skipped: SkippedHarness[] = [];
  const conflicts: InstallConflict[] = [];

  for (const harness of harnesses) {
    const info = yield* followPath(harness.folder);

    if (typeof info === 'string') {
      skipped.push({ harness: harness.name, folder: harness.folder });
    } else if (info.type === 'Directory') {
      installed.push(harness);
    } else {
      conflicts.push({ path: harness.folder, reason: 'a file where fyr needs a folder' });
    }
  }

  return { installed, skipped, conflicts };
});
