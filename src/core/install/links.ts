import { isAbsolute, join, normalize } from 'node:path';

import { Effect, FileSystem } from 'effect';
import type { PlatformError } from 'effect';

import type { Harness } from './harnesses.ts';
import {
  findPathKindProblem,
  isInside,
  listEntryNames,
  readEntry,
  resolveRealPath,
} from './paths.ts';
import type { ExistingEntry } from './paths.ts';
import { combinePlanParts, conflictAt, noChange } from './plan.ts';
import type { InstallConflict, PlanPart } from './plan.ts';
import { listRuleNames } from './rules.ts';

interface LinkSource {
  folder: string;
  names: string[];
}

interface LinkFolder {
  path: string;
  sources: LinkSource[];
}

interface LinkFolderList {
  folders: LinkFolder[];
  conflicts: InstallConflict[];
}

const readSkillSource = Effect.fn('readSkillSource')(function* (
  folder: string,
): Effect.fn.Return<LinkSource, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const entries = (yield* fileSystem.readDirectory(folder)).toSorted();

  const names = yield* Effect.filter(entries, (name) =>
    fileSystem.lstat(join(folder, name)).pipe(Effect.map((info) => info.type === 'Directory')),
  );

  return { folder, names };
});

const isPlainAbsolutePath = (path: string): boolean => isAbsolute(path) && normalize(path) === path;

const isOwnedEntry = (
  entry: ExistingEntry,
  sourceFolders: string[],
): entry is Extract<ExistingEntry, { kind: 'link' }> => {
  if (entry.kind !== 'link') {
    return false;
  }

  if (entry.exists) {
    return sourceFolders.some((folder) => isInside(entry.target, folder));
  }

  return (
    isPlainAbsolutePath(entry.written) &&
    sourceFolders.some((folder) => isInside(entry.written, folder))
  );
};

const describeForeignEntry = (entry: Exclude<ExistingEntry, { kind: 'missing' }>): string => {
  if (entry.kind === 'link') {
    return `a link to ${entry.target}`;
  }

  return `a ${entry.kind} that fyr does not own`;
};

const planWantedLink = Effect.fn('planWantedLink')(function* (
  path: string,
  target: string,
  sourceFolders: string[],
): Effect.fn.Return<PlanPart, PlatformError.PlatformError, FileSystem.FileSystem> {
  const entry = yield* readEntry(path);

  if (entry.kind === 'missing') {
    return { actions: [{ kind: 'link', path, target }], conflicts: [] };
  }

  if (!isOwnedEntry(entry, sourceFolders)) {
    return conflictAt(path, describeForeignEntry(entry));
  }

  if (entry.target === target) {
    return noChange;
  }

  return {
    actions: [{ kind: 'relink', path, target, previousTarget: entry.written }],
    conflicts: [],
  };
});

const planUnwantedEntry = Effect.fn('planUnwantedEntry')(function* (
  path: string,
  sourceFolders: string[],
): Effect.fn.Return<PlanPart, PlatformError.PlatformError, FileSystem.FileSystem> {
  const entry = yield* readEntry(path);

  if (!isOwnedEntry(entry, sourceFolders)) {
    return noChange;
  }

  return { actions: [{ kind: 'remove', path, previousTarget: entry.written }], conflicts: [] };
});

const planLinkFolder = Effect.fn('planLinkFolder')(function* (
  folder: LinkFolder,
): Effect.fn.Return<PlanPart, PlatformError.PlatformError, FileSystem.FileSystem> {
  const problem = yield* findPathKindProblem(folder.path, 'folder');

  if (problem !== undefined) {
    return conflictAt(folder.path, problem);
  }

  const existingNames = yield* listEntryNames(folder.path);
  const sourceFolders = folder.sources.map((source) => source.folder);
  const wantedNames = folder.sources.flatMap((source) => source.names);
  const names = [...new Set([...wantedNames, ...existingNames])].toSorted();

  const parts = yield* Effect.forEach(names, (name) => {
    const path = join(folder.path, name);
    const source = folder.sources.find((candidate) => candidate.names.includes(name));

    return source === undefined
      ? planUnwantedEntry(path, sourceFolders)
      : planWantedLink(path, join(source.folder, name), sourceFolders);
  });

  return combinePlanParts(parts);
});

export const planCommandLink = Effect.fn('planCommandLink')(function* (
  home: string,
  source: string,
): Effect.fn.Return<PlanPart, PlatformError.PlatformError, FileSystem.FileSystem> {
  const folder = join(home, '.local/bin');
  const problem = yield* findPathKindProblem(folder, 'folder');

  if (problem !== undefined) {
    return conflictAt(folder, problem);
  }

  return yield* planWantedLink(join(folder, 'fyr'), join(source, 'src/cli.ts'), [
    join(source, 'src'),
  ]);
});

const listLinkFolders = Effect.fn('listLinkFolders')(function* (
  installed: Harness[],
  source: string,
): Effect.fn.Return<LinkFolderList, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fyrSkills = yield* readSkillSource(join(source, 'skills'));
  const externalSkills = yield* readSkillSource(join(source, 'external-skills'));
  const ruleNames = yield* listRuleNames(source);
  const skills = [fyrSkills, externalSkills];
  const rules = [{ folder: join(source, 'rules'), names: ruleNames }];

  const wanted = installed.flatMap((harness) => [
    ...(harness.skillsFolder === undefined
      ? []
      : [{ path: harness.skillsFolder, sources: skills }]),
    ...(harness.rules.kind === 'links' ? [{ path: harness.rules.folder, sources: rules }] : []),
  ]);

  const folders = new Map<string, LinkFolder>();
  const conflicts: InstallConflict[] = [];

  for (const folder of wanted) {
    const realFolder = yield* resolveRealPath(folder.path);
    const known = folders.get(realFolder);

    if (known === undefined) {
      folders.set(realFolder, folder);
    } else if (known.sources !== folder.sources) {
      const reason = `the same folder as ${known.path}, which needs other links`;

      conflicts.push({ path: folder.path, reason });
    }
  }

  return { folders: [...folders.values()], conflicts };
});

export const planHarnessLinks = Effect.fn('planHarnessLinks')(function* (
  installed: Harness[],
  source: string,
): Effect.fn.Return<PlanPart, PlatformError.PlatformError, FileSystem.FileSystem> {
  const { folders, conflicts } = yield* listLinkFolders(installed, source);
  const plans = yield* Effect.forEach(folders, (folder) => planLinkFolder(folder));

  return combinePlanParts([...plans, { actions: [], conflicts }]);
});
