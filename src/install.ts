import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import { placeBlock, renderBlock } from './agentsBlock.ts';

type InstallAction =
  | { kind: 'link'; path: string; target: string }
  | { kind: 'relink'; path: string; target: string }
  | { kind: 'remove'; path: string }
  | {
      kind: 'writeBlock';
      path: string;
      text: string;
      previousLineCount: number | undefined;
      lineCount: number;
    };

interface InstallConflict {
  path: string;
  reason: string;
}

interface SkippedHarness {
  harness: string;
  folder: string;
}

export interface InstallPlan {
  actions: InstallAction[];
  conflicts: InstallConflict[];
  skipped: SkippedHarness[];
}

export interface InstallPaths {
  home: string;
  source: string;
  codexHome: string;
}

type RulesDelivery = { kind: 'links'; folder: string } | { kind: 'block'; file: string };

interface Harness {
  name: string;
  folder: string;
  skillsFolder: string;
  rules: RulesDelivery;
}

interface LinkFolder {
  path: string;
  sourceFolder: string;
  names: string[];
}

interface PlanPart {
  actions: InstallAction[];
  conflicts: InstallConflict[];
}

interface RuleFile {
  path: string;
  text: string;
}

type ExistingEntry =
  | { kind: 'missing' }
  | { kind: 'link'; target: string }
  | { kind: 'folder' }
  | { kind: 'file' };

const listSkillNames = (source: string): string[] => {
  return readdirSync(join(source, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
};

const listRuleNames = (source: string): string[] => {
  return readdirSync(join(source, 'rules'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .toSorted();
};

const listEntryNames = (folder: string): string[] => {
  return existsSync(folder) ? readdirSync(folder) : [];
};

const isInside = (path: string, folder: string): boolean => path.startsWith(`${folder}${sep}`);

const readEntry = (path: string): ExistingEntry => {
  const stats = lstatSync(path, { throwIfNoEntry: false });

  if (stats === undefined) {
    return { kind: 'missing' };
  }

  if (stats.isSymbolicLink()) {
    return { kind: 'link', target: resolve(realpathSync(dirname(path)), readlinkSync(path)) };
  }

  return stats.isDirectory() ? { kind: 'folder' } : { kind: 'file' };
};

const findPathKindProblem = (path: string, needed: 'folder' | 'file'): string | undefined => {
  const stats = statSync(path, { throwIfNoEntry: false });

  if (stats === undefined) {
    const entry = readEntry(path);

    return entry.kind === 'link' ? `a link to ${entry.target}, which does not exist` : undefined;
  }

  const kind = stats.isDirectory() ? 'folder' : 'file';

  return kind === needed ? undefined : `a ${kind} where fyr needs a ${needed}`;
};

const describeForeignEntry = (entry: Exclude<ExistingEntry, { kind: 'missing' }>): string => {
  if (entry.kind === 'link') {
    return `a link to ${entry.target}`;
  }

  return `a ${entry.kind} that fyr does not own`;
};

const noChange: PlanPart = { actions: [], conflicts: [] };

const conflictAt = (path: string, reason: string): PlanPart => ({
  actions: [],
  conflicts: [{ path, reason }],
});

const planWantedLink = (path: string, target: string, sourceFolder: string): PlanPart => {
  const entry = readEntry(path);

  if (entry.kind === 'missing') {
    return { actions: [{ kind: 'link', path, target }], conflicts: [] };
  }

  const isOwned = entry.kind === 'link' && isInside(entry.target, sourceFolder);

  if (!isOwned) {
    return conflictAt(path, describeForeignEntry(entry));
  }

  return entry.target === target
    ? noChange
    : { actions: [{ kind: 'relink', path, target }], conflicts: [] };
};

const planUnwantedEntry = (path: string, sourceFolder: string): PlanPart => {
  const entry = readEntry(path);
  const isOwned = entry.kind === 'link' && isInside(entry.target, sourceFolder);

  return isOwned ? { actions: [{ kind: 'remove', path }], conflicts: [] } : noChange;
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

const countLines = (text: string): number => text.split('\n').length;

const findBlockLineCount = (fileText: string | undefined): number | undefined => {
  const block = /<!-- fyr:start -->[\s\S]*?<!-- fyr:end -->/.exec(fileText ?? '')?.[0];

  return block === undefined ? undefined : countLines(block);
};

const planBlockText = (path: string, fileText: string | undefined, block: string): PlanPart => {
  const placement = placeBlock(fileText, block);

  if (placement.kind === 'brokenMarkers') {
    const reason = 'broken fyr markers; keep one start marker before one end marker';

    return conflictAt(path, reason);
  }

  if (placement.text === fileText) {
    return noChange;
  }

  const action: InstallAction = {
    kind: 'writeBlock',
    path,
    text: placement.text,
    previousLineCount: findBlockLineCount(fileText),
    lineCount: countLines(block),
  };

  return { actions: [action], conflicts: [] };
};

const readUtf8Text = (path: string): string | undefined => {
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');

  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
};

const planBlock = (path: string, block: string, source: string): PlanPart => {
  const problem = findPathKindProblem(path, 'file');

  if (problem !== undefined) {
    return conflictAt(path, problem);
  }

  if (!existsSync(path)) {
    return planBlockText(path, undefined, block);
  }

  const realPath = realpathSync(path);

  if (isInside(realPath, source)) {
    return conflictAt(path, `a link into the fyr source at ${realPath}`);
  }

  const fileText = readUtf8Text(path);

  if (fileText === undefined) {
    return conflictAt(path, 'not valid UTF-8, so fyr cannot keep its other text byte for byte');
  }

  return planBlockText(path, fileText, block);
};

const findRealFolder = (path: string): string => (existsSync(path) ? realpathSync(path) : path);

const listLinkFolders = (installed: Harness[], source: string): LinkFolder[] => {
  const skills = { sourceFolder: join(source, 'skills'), names: listSkillNames(source) };
  const rules = { sourceFolder: join(source, 'rules'), names: listRuleNames(source) };
  const folders = new Map<string, LinkFolder>();

  for (const harness of installed) {
    folders.set(findRealFolder(harness.skillsFolder), { path: harness.skillsFolder, ...skills });

    if (harness.rules.kind === 'links') {
      const rulesFolder = harness.rules.folder;

      folders.set(findRealFolder(rulesFolder), { path: rulesFolder, ...rules });
    }
  }

  return [...folders.values()];
};

const readRuleFiles = (source: string): RuleFile[] => {
  return listRuleNames(source).map((name) => {
    const path = join(source, 'rules', name);

    return { path, text: readFileSync(path, 'utf8') };
  });
};

const holdsMarker = (text: string): boolean => {
  return text.includes('<!-- fyr:start -->') || text.includes('<!-- fyr:end -->');
};

const findMarkerConflicts = (rules: RuleFile[]): InstallConflict[] => {
  return rules
    .filter((rule) => holdsMarker(rule.text))
    .map((rule) => ({
      path: rule.path,
      reason: 'holds a fyr marker, which would break the block',
    }));
};

const findCodexInstructions = (codexHome: string): string => {
  const overridePath = join(codexHome, 'AGENTS.override.md');
  const isOverrideFile = statSync(overridePath, { throwIfNoEntry: false })?.isFile() === true;
  const isOverrideUsed = isOverrideFile && readFileSync(overridePath, 'utf8').trim() !== '';

  return isOverrideUsed ? overridePath : join(codexHome, 'AGENTS.md');
};

const listHarnesses = (paths: InstallPaths): Harness[] => {
  const sharedSkillsFolder = join(paths.home, '.agents/skills');

  return [
    {
      name: 'Claude Code',
      folder: join(paths.home, '.claude'),
      skillsFolder: join(paths.home, '.claude/skills'),
      rules: { kind: 'links', folder: join(paths.home, '.claude/rules') },
    },
    {
      name: 'Codex',
      folder: paths.codexHome,
      skillsFolder: sharedSkillsFolder,
      rules: { kind: 'block', file: findCodexInstructions(paths.codexHome) },
    },
    {
      name: 'Pi',
      folder: join(paths.home, '.pi/agent'),
      skillsFolder: sharedSkillsFolder,
      rules: { kind: 'block', file: join(paths.home, '.pi/agent/AGENTS.md') },
    },
  ];
};

export const planInstall = (paths: InstallPaths): InstallPlan => {
  const harnesses = listHarnesses(paths);
  const installed = harnesses.filter((harness) => existsSync(harness.folder));

  const skipped = harnesses
    .filter((harness) => !installed.includes(harness))
    .map((harness) => ({ harness: harness.name, folder: harness.folder }));

  const rules = readRuleFiles(paths.source);
  const block = renderBlock(rules.map((rule) => rule.text));

  const blockFiles = installed.flatMap((harness) =>
    harness.rules.kind === 'block' ? [harness.rules.file] : [],
  );

  const markerConflicts = blockFiles.length > 0 ? findMarkerConflicts(rules) : [];

  const parts = [
    ...listLinkFolders(installed, paths.source).map(planLinkFolder),
    ...blockFiles.map((file) => planBlock(file, block, paths.source)),
    { actions: [], conflicts: markerConflicts },
  ];

  return {
    actions: parts.flatMap((part) => part.actions),
    conflicts: parts.flatMap((part) => part.conflicts),
    skipped,
  };
};

const applyAction = (action: InstallAction): void => {
  if (action.kind === 'writeBlock') {
    writeFileSync(action.path, action.text);

    return;
  }

  if (action.kind !== 'link') {
    unlinkSync(action.path);
  }

  if (action.kind !== 'remove') {
    mkdirSync(dirname(action.path), { recursive: true });
    symlinkSync(action.target, action.path);
  }
};

export const applyInstall = (plan: InstallPlan): void => {
  if (plan.conflicts.length > 0) {
    throw new Error('fyr install cannot apply a plan with conflicts');
  }

  for (const action of plan.actions) {
    applyAction(action);
  }
};

const shortenPath = (path: string, home: string): string => {
  return isInside(path, home) ? `~${path.slice(home.length)}` : path;
};

const describeAction = (action: InstallAction, home: string): string => {
  const path = shortenPath(action.path, home);

  if (action.kind === 'remove') {
    return `remove ${path}`;
  }

  if (action.kind !== 'writeBlock') {
    return `${action.kind} ${path} to ${action.target}`;
  }

  return action.previousLineCount === undefined
    ? `add block to ${path} (${action.lineCount} lines)`
    : `update block in ${path} (from ${action.previousLineCount} to ${action.lineCount} lines)`;
};

export const describePlan = (plan: InstallPlan, home: string): string => {
  const lines = [
    ...plan.skipped.map(
      (skipped) => `Skip ${skipped.harness}: ${shortenPath(skipped.folder, home)} does not exist`,
    ),
    ...plan.actions.map((action) => describeAction(action, home)),
    ...plan.conflicts.map(
      (conflict) => `conflict ${shortenPath(conflict.path, home)}: ${conflict.reason}`,
    ),
  ];

  return lines.map((line) => `${line}\n`).join('');
};
