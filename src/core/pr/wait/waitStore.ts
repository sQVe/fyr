import type {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { hasErrorCode, processHasExited } from '../../process.ts';
import type { Snapshot } from '../events.ts';

// The calls of the file system that the store makes, each as `node:fs` has it.
export interface StoreFiles {
  existsSync: typeof existsSync;
  linkSync: typeof linkSync;
  mkdirSync: typeof mkdirSync;
  readFileSync: typeof readFileSync;
  renameSync: typeof renameSync;
  rmSync: typeof rmSync;
  writeFileSync: typeof writeFileSync;
}

export type LockResult =
  | { outcome: 'taken'; release: () => void }
  | { outcome: 'held'; pid: number };

type JsonRecord = Record<string, unknown>;

const pullRequestStates: Record<Snapshot['state'], true> = {
  open: true,
  merged: true,
  closed: true,
};

const checkStates: Record<Snapshot['checks'][number]['state'], true> = {
  passed: true,
  failed: true,
  pending: true,
  skipped: true,
  neutral: true,
  missing: true,
};

const processIdPattern = /^[1-9]\d*$/u;

// Node refuses to ask about a process ID past this one, so no process has a higher one.
const largestProcessId = 2_147_483_647;

// The node ID of a pull request names it across repositories and renames. An ID of the older
// format can hold a slash, and encoded it holds none.
const findFile = (folder: string, id: string, extension: string): string =>
  join(folder, `${encodeURIComponent(id)}.${extension}`);

const readLock = (lockFile: string, files: StoreFiles): string | undefined => {
  try {
    return files.readFileSync(lockFile, 'utf8');
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return undefined;
    }

    throw error;
  }
};

// The process that the content of a lock names, when it still runs. A lock whose process has ended,
// or that names no process, has no holder.
const findHolder = (content: string): number | undefined => {
  const pid = Number(content);
  const namesProcess = processIdPattern.test(content) && pid <= largestProcessId;

  return namesProcess && !processHasExited(pid) ? pid : undefined;
};

// Makes the lock unless one exists, and says whether it did. A link either makes the whole lock or
// fails, so no reader sees a lock without its process ID, and no watcher replaces the lock of
// another.
const makeLock = (lockFile: string, files: StoreFiles): boolean => {
  const ownFile = `${lockFile}.${process.pid}`;

  files.writeFileSync(ownFile, String(process.pid));

  try {
    files.linkSync(ownFile, lockFile);

    return true;
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return false;
    }

    throw error;
  } finally {
    files.rmSync(ownFile);
  }
};

const releaseLock = (lockFile: string, files: StoreFiles): void => {
  const isOwnLock = readLock(lockFile, files) === String(process.pid);

  if (isOwnLock) {
    files.rmSync(lockFile, { force: true });
  }
};

export const takeLock = (folder: string, id: string, files: StoreFiles): LockResult => {
  const lockFile = findFile(folder, id, 'lock');

  files.mkdirSync(folder, { recursive: true });

  const content = readLock(lockFile, files);
  const holder = content === undefined ? undefined : findHolder(content);

  if (holder !== undefined) {
    return { outcome: 'held', pid: holder };
  }

  const isLeftBehind = content !== undefined;

  if (isLeftBehind) {
    files.rmSync(lockFile, { force: true });
  }

  // Another watcher made the lock since the look above, so the next look finds its holder.
  if (!makeLock(lockFile, files)) {
    return takeLock(folder, id, files);
  }

  return {
    outcome: 'taken',
    release: () => {
      releaseLock(lockFile, files);
    },
  };
};

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isCheckRow = (value: unknown): value is Snapshot['checks'][number] => {
  if (!isRecord(value)) {
    return false;
  }

  const hasKnownState = typeof value.state === 'string' && Object.hasOwn(checkStates, value.state);
  const hasKnownApp = value.appId === undefined || typeof value.appId === 'number';

  return [typeof value.name === 'string', hasKnownState, hasKnownApp].every(Boolean);
};

const isSnapshot = (value: unknown): value is Snapshot => {
  if (!isRecord(value)) {
    return false;
  }

  const hasKnownState =
    typeof value.state === 'string' && Object.hasOwn(pullRequestStates, value.state);

  const hasHead = typeof value.head === 'string' && typeof value.mergeState === 'string';
  const hasKnownBase = value.baseHead === undefined || typeof value.baseHead === 'string';
  const hasChecks = Array.isArray(value.checks) && value.checks.every(isCheckRow);
  const hasLists = isStringList(value.botReviewIds) && isStringList(value.activityIds);

  return [hasKnownState, hasHead, hasKnownBase, hasChecks, hasLists].every(Boolean);
};

const parseJson = (text: string, stateFile: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`the saved state in ${stateFile} is not JSON; delete the file to start again`);
  }
};

export const loadSnapshot = (
  folder: string,
  id: string,
  files: StoreFiles,
): Snapshot | undefined => {
  const stateFile = findFile(folder, id, 'json');

  if (!files.existsSync(stateFile)) {
    return undefined;
  }

  const saved = parseJson(files.readFileSync(stateFile, 'utf8'), stateFile);

  if (!isSnapshot(saved)) {
    throw new Error(
      `the saved state in ${stateFile} is not a snapshot of a pull request; ` +
        'delete the file to start again',
    );
  }

  return saved;
};

// A rename replaces the file in one step, so a watcher that stops here leaves the earlier state.
export const saveSnapshot = (
  folder: string,
  id: string,
  snapshot: Snapshot,
  files: StoreFiles,
): void => {
  const stateFile = findFile(folder, id, 'json');
  const temporaryFile = `${stateFile}.${process.pid}`;

  files.mkdirSync(folder, { recursive: true });
  files.writeFileSync(temporaryFile, JSON.stringify(snapshot));
  files.renameSync(temporaryFile, stateFile);
};
