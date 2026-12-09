import type { Stats } from 'node:fs';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';

import { placeBlock, renderBlock } from './agentsBlock.ts';

export { listPackageProblems } from './packages.ts';

type InstallAction =
  | { kind: 'link'; path: string; target: string }
  | { kind: 'relink'; path: string; target: string; previousTarget: string }
  | { kind: 'remove'; path: string; previousTarget: string }
  | {
      kind: 'writeBlock';
      path: string;
      destination: string;
      text: string;
      previousText: string | undefined;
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
  claudeHome: string;
  codexHome: string;
}

interface BlockFile {
  path: string;
  read?: { destination: string; text: string | undefined };
}

type RulesDelivery = { kind: 'links'; folder: string } | { kind: 'block'; file: BlockFile };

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

interface LinkFolderList {
  folders: LinkFolder[];
  conflicts: InstallConflict[];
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
  | { kind: 'link'; written: string; target: string; exists: boolean }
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

const isErrorCode = (error: unknown, code: string): boolean => {
  return error instanceof Error && 'code' in error && error.code === code;
};

const followPath = (path: string): Stats | 'missing' | 'loop' => {
  try {
    return statSync(path, { throwIfNoEntry: false }) ?? 'missing';
  } catch (error) {
    if (isErrorCode(error, 'ELOOP')) {
      return 'loop';
    }

    throw error;
  }
};

const isFolder = (path: string): boolean => {
  const stats = followPath(path);

  return typeof stats !== 'string' && stats.isDirectory();
};

const readLinkTarget = (path: string): string => {
  return resolve(realpathSync.native(dirname(path)), readlinkSync(path));
};

const readEntry = (path: string): ExistingEntry => {
  const stats = lstatSync(path, { throwIfNoEntry: false });

  if (stats === undefined) {
    return { kind: 'missing' };
  }

  if (!stats.isSymbolicLink()) {
    return stats.isDirectory() ? { kind: 'folder' } : { kind: 'file' };
  }

  const exists = existsSync(path);
  const target = exists ? realpathSync.native(path) : readLinkTarget(path);

  return { kind: 'link', written: readlinkSync(path), target, exists };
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

const findNearestAncestor = (path: string): string => {
  let ancestor = dirname(path);

  while (lstatSync(ancestor, { throwIfNoEntry: false }) === undefined) {
    ancestor = dirname(ancestor);
  }

  return ancestor;
};

const findAncestorProblem = (path: string): string | undefined => {
  const ancestor = findNearestAncestor(path);
  const stats = followPath(ancestor);

  if (stats === 'loop') {
    return `${ancestor} is a link that loops`;
  }

  if (stats === 'missing') {
    return `${ancestor} is a link to ${readLinkTarget(ancestor)}, which does not exist`;
  }

  return stats.isDirectory() ? undefined : `${ancestor} is a file where fyr needs a folder`;
};

const describeKind = (stats: Stats): string => {
  if (stats.isDirectory()) {
    return 'folder';
  }

  return stats.isFile() ? 'file' : 'special file';
};

const findPathKindProblem = (path: string, needed: 'folder' | 'file'): string | undefined => {
  const ancestorProblem = findAncestorProblem(path);

  if (ancestorProblem !== undefined) {
    return ancestorProblem;
  }

  const stats = followPath(path);

  if (stats === 'loop') {
    return 'a link that loops';
  }

  if (stats === 'missing') {
    const entry = readEntry(path);

    return entry.kind === 'link' ? `a link to ${entry.target}, which does not exist` : undefined;
  }

  const kind = describeKind(stats);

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

const planCommandLink = (home: string, source: string): PlanPart => {
  const folder = join(home, '.local/bin');
  const problem = findPathKindProblem(folder, 'folder');

  if (problem !== undefined) {
    return conflictAt(folder, problem);
  }

  return planWantedLink(join(folder, 'fyr'), join(source, 'src/cli.ts'), join(source, 'src'));
};

const countLines = (text: string): number => text.split('\n').length;

const markerProblems = {
  missingMarker: 'missing a fyr start or end marker',
  repeatedMarker: 'repeated fyr start or end markers',
  reversedMarkers: 'the fyr end marker comes before the start marker',
};

const planBlockText = (
  path: string,
  destination: string,
  fileText: string | undefined,
  block: string,
): PlanPart => {
  const placement = placeBlock(fileText, block);

  if (placement.kind !== 'placed') {
    return conflictAt(path, markerProblems[placement.kind]);
  }

  if (placement.text === fileText) {
    return noChange;
  }

  const previousLineCount =
    placement.previousBlock === undefined ? undefined : countLines(placement.previousBlock);

  const action: InstallAction = {
    kind: 'writeBlock',
    path,
    destination,
    text: placement.text,
    previousText: fileText,
    previousLineCount,
    lineCount: countLines(block),
  };

  return { actions: [action], conflicts: [] };
};

// A path that does not exist yet resolves through its nearest existing parent, so two paths that
// will name one file share a key before either exists.
const resolveRealPath = (path: string): string => {
  if (existsSync(path)) {
    return realpathSync.native(path);
  }

  const parent = dirname(path);

  return parent === path ? path : join(resolveRealPath(parent), basename(path));
};

const readUtf8Text = (path: string): string | undefined => {
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');

  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
};

const planBlock = (file: BlockFile, block: string, source: string): PlanPart => {
  const { path, read } = file;
  const problem = findPathKindProblem(path, 'file');

  if (problem !== undefined) {
    return conflictAt(path, problem);
  }

  const destination = resolveRealPath(path);

  if (isInside(destination, source)) {
    return conflictAt(path, `a link into the fyr source at ${destination}`);
  }

  if (!existsSync(path)) {
    return planBlockText(path, destination, undefined, block);
  }

  const fileText = read?.destination === destination ? read.text : readUtf8Text(destination);

  if (fileText === undefined) {
    return conflictAt(path, 'not valid UTF-8, so fyr cannot keep its other text byte for byte');
  }

  return planBlockText(path, destination, fileText, block);
};

const dedupeByRealPath = (files: BlockFile[]): BlockFile[] => {
  const byRealPath = new Map<string, BlockFile>();

  for (const file of files) {
    const realPath = resolveRealPath(file.path);

    if (!byRealPath.has(realPath)) {
      byRealPath.set(realPath, file);
    }
  }

  return [...byRealPath.values()];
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

const planRuleBlocks = (files: BlockFile[], source: string): PlanPart[] => {
  if (files.length === 0) {
    return [];
  }

  const rules: RuleFile[] = [];
  const conflicts: InstallConflict[] = [];

  for (const name of listRuleNames(source)) {
    const path = join(source, 'rules', name);
    const text = readUtf8Text(path);

    if (text === undefined) {
      conflicts.push({
        path,
        reason: 'not valid UTF-8, so fyr cannot copy it into the rules block',
      });

      continue;
    }

    rules.push({ path, text });
  }

  if (conflicts.length > 0) {
    return [{ actions: [], conflicts }];
  }

  const block = renderBlock(rules.map((rule) => rule.text));

  return [
    ...files.map((file) => planBlock(file, block, source)),
    { actions: [], conflicts: findMarkerConflicts(rules) },
  ];
};

const findCodexInstructions = (codexHome: string): BlockFile => {
  const agents = { path: join(codexHome, 'AGENTS.md') };
  const overridePath = join(codexHome, 'AGENTS.override.md');

  if (!isFolder(codexHome)) {
    return agents;
  }

  if (lstatSync(overridePath, { throwIfNoEntry: false }) === undefined) {
    return agents;
  }

  const stats = followPath(overridePath);

  if (typeof stats === 'string' || !stats.isFile()) {
    return { path: overridePath };
  }

  const destination = resolveRealPath(overridePath);
  const text = readUtf8Text(destination);

  return text?.trim() === '' ? agents : { path: overridePath, read: { destination, text } };
};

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

  return [
    ...claudeHarnesses,
    ...codexHarnesses,
    {
      name: 'Pi',
      folder: join(paths.home, '.pi/agent'),
      skillsFolder: sharedSkillsFolder,
      rules: { kind: 'block', file: { path: join(paths.home, '.pi/agent/AGENTS.md') } },
    },
  ];
};

export const planInstall = (paths: InstallPaths): InstallPlan => {
  const harnesses = listHarnesses(paths);
  const present = harnesses.filter((harness) => existsSync(harness.folder));
  const installed = present.filter((harness) => isFolder(harness.folder));

  const skipped = harnesses
    .filter((harness) => !present.includes(harness))
    .map((harness) => ({ harness: harness.name, folder: harness.folder }));

  const harnessConflicts = present
    .filter((harness) => !installed.includes(harness))
    .map((harness) => ({ path: harness.folder, reason: 'a file where fyr needs a folder' }));

  const blockFiles = dedupeByRealPath(
    installed.flatMap((harness) => (harness.rules.kind === 'block' ? [harness.rules.file] : [])),
  );

  const linkFolders = listLinkFolders(installed, paths.source);

  const parts = [
    { actions: [], conflicts: harnessConflicts },
    ...linkFolders.folders.map(planLinkFolder),
    { actions: [], conflicts: linkFolders.conflicts },
    ...planRuleBlocks(blockFiles, paths.source),
    planCommandLink(paths.home, paths.source),
  ];

  return {
    actions: parts.flatMap((part) => part.actions),
    conflicts: parts.flatMap((part) => part.conflicts),
    skipped,
  };
};

const permissionBits = 0o7777;

const changedAfterPlan = (path: string): Error => {
  return new Error(`${path} changed after the plan; run fyr install again`);
};

// The temporary file lives in a fresh private folder, so nothing planted beside the destination can
// redirect the write.
const replaceFileText = (path: string, text: string): void => {
  const mode = statSync(path, { throwIfNoEntry: false })?.mode;
  const temporaryFolder = mkdtempSync(join(dirname(path), '.fyr-install-'));
  const temporaryPath = join(temporaryFolder, basename(path));

  try {
    writeFileSync(temporaryPath, text);

    if (mode !== undefined) {
      chmodSync(temporaryPath, mode & permissionBits);
    }

    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryFolder, { recursive: true });
  }
};

const readLinkText = (path: string): string | undefined => {
  const isLink = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

  return isLink ? readlinkSync(path) : undefined;
};

const hasPreviousText = (path: string, previousText: string | undefined): boolean => {
  const stats = lstatSync(path, { throwIfNoEntry: false });

  if (previousText === undefined) {
    return stats === undefined;
  }

  return stats?.isFile() === true && readUtf8Text(path) === previousText;
};

const isUnchangedSincePlan = (action: InstallAction): boolean => {
  if (action.kind === 'link') {
    return lstatSync(action.path, { throwIfNoEntry: false }) === undefined;
  }

  if (action.kind !== 'writeBlock') {
    return readLinkText(action.path) === action.previousTarget;
  }

  const sameDestination = resolveRealPath(action.path) === action.destination;

  return sameDestination && hasPreviousText(action.destination, action.previousText);
};

const applyAction = (action: InstallAction): void => {
  if (action.kind === 'writeBlock') {
    replaceFileText(action.destination, action.text);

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

  const changedAction = plan.actions.find((action) => !isUnchangedSincePlan(action));

  if (changedAction !== undefined) {
    throw changedAfterPlan(changedAction.path);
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
