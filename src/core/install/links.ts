import { readdirSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';

import type { Harness } from './harnesses.ts';
import {
  findPathKindProblem,
  isInside,
  listEntryNames,
  readEntry,
  resolveRealPath,
} from './paths.ts';
import type { ExistingEntry } from './paths.ts';
import { conflictAt, noChange } from './plan.ts';
import type { InstallConflict, PlanPart } from './plan.ts';
import { listRuleNames } from './rules.ts';

interface LinkFolder {
  path: string;
  sourceFolder: string;
  names: string[];
}

interface LinkFolderList {
  folders: LinkFolder[];
  conflicts: InstallConflict[];
}

const listSkillNames = (source: string): string[] => {
  return readdirSync(join(source, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
};

const isPlainAbsolutePath = (path: string): boolean => isAbsolute(path) && normalize(path) === path;

const isOwnedEntry = (
  entry: ExistingEntry,
  sourceFolder: string,
): entry is Extract<ExistingEntry, { kind: 'link' }> => {
  if (entry.kind !== 'link') {
    return false;
  }

  if (entry.exists) {
    return isInside(entry.target, sourceFolder);
  }

  return isPlainAbsolutePath(entry.written) && isInside(entry.written, sourceFolder);
};

const describeForeignEntry = (entry: Exclude<ExistingEntry, { kind: 'missing' }>): string => {
  if (entry.kind === 'link') {
    return `a link to ${entry.target}`;
  }

  return `a ${entry.kind} that fyr does not own`;
};

const planWantedLink = (path: string, target: string, sourceFolder: string): PlanPart => {
  const entry = readEntry(path);

  if (entry.kind === 'missing') {
    return { actions: [{ kind: 'link', path, target }], conflicts: [] };
  }

  if (!isOwnedEntry(entry, sourceFolder)) {
    return conflictAt(path, describeForeignEntry(entry));
  }

  if (entry.target === target) {
    return noChange;
  }

  return {
    actions: [{ kind: 'relink', path, target, previousTarget: entry.written }],
    conflicts: [],
  };
};

const planUnwantedEntry = (path: string, sourceFolder: string): PlanPart => {
  const entry = readEntry(path);

  if (!isOwnedEntry(entry, sourceFolder)) {
    return noChange;
  }

  return { actions: [{ kind: 'remove', path, previousTarget: entry.written }], conflicts: [] };
};

const planLinkFolder = (folder: LinkFolder): PlanPart => {
  const problem = findPathKindProblem(folder.path, 'folder');

  if (problem !== undefined) {
    return conflictAt(folder.path, problem);
  }

  const names = [...new Set([...folder.names, ...listEntryNames(folder.path)])].toSorted();

  const parts = names.map((name) => {
    const path = join(folder.path, name);

    return folder.names.includes(name)
      ? planWantedLink(path, join(folder.sourceFolder, name), folder.sourceFolder)
      : planUnwantedEntry(path, folder.sourceFolder);
  });

  return {
    actions: parts.flatMap((part) => part.actions),
    conflicts: parts.flatMap((part) => part.conflicts),
  };
};

export const planCommandLink = (home: string, source: string): PlanPart => {
  const folder = join(home, '.local/bin');
  const problem = findPathKindProblem(folder, 'folder');

  if (problem !== undefined) {
    return conflictAt(folder, problem);
  }

  return planWantedLink(join(folder, 'fyr'), join(source, 'src/cli.ts'), join(source, 'src'));
};

const listLinkFolders = (installed: Harness[], source: string): LinkFolderList => {
  const skills = { sourceFolder: join(source, 'skills'), names: listSkillNames(source) };
  const rules = { sourceFolder: join(source, 'rules'), names: listRuleNames(source) };

  const wanted = installed.flatMap((harness) => [
    { path: harness.skillsFolder, ...skills },
    ...(harness.rules.kind === 'links' ? [{ path: harness.rules.folder, ...rules }] : []),
  ]);

  const folders = new Map<string, LinkFolder>();
  const conflicts: InstallConflict[] = [];

  for (const folder of wanted) {
    const realFolder = resolveRealPath(folder.path);
    const known = folders.get(realFolder);

    if (known === undefined) {
      folders.set(realFolder, folder);
    } else if (known.sourceFolder !== folder.sourceFolder) {
      const reason = `the same folder as ${known.path}, which needs other links`;

      conflicts.push({ path: folder.path, reason });
    }
  }

  return { folders: [...folders.values()], conflicts };
};

export const planHarnessLinks = (installed: Harness[], source: string): PlanPart => {
  const { folders, conflicts } = listLinkFolders(installed, source);
  const plans = folders.map(planLinkFolder);

  return {
    actions: plans.flatMap((plan) => plan.actions),
    conflicts: [...plans.flatMap((plan) => plan.conflicts), ...conflicts],
  };
};
