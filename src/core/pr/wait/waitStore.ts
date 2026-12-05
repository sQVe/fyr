import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { Snapshot } from '../events.ts';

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

// The address of a pull request names it across repositories, and encoded it holds no slash.
const findFile = (folder: string, url: string, extension: string): string =>
  join(folder, `${encodeURIComponent(url)}.${extension}`);

const readHolder = (lockFile: string): number | undefined => {
  if (!existsSync(lockFile)) {
    return undefined;
  }

  const content = readFileSync(lockFile, 'utf8');

  return processIdPattern.test(content) ? Number(content) : undefined;
};

// Signal 0 only asks whether the process exists. `EPERM` means it does, under another user.
const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
};

// Takes the lock of one pull request, or says which process holds it. A lock whose process has
// ended, or that names no process, counts as free.
export const takeLock = (folder: string, url: string): LockResult => {
  const lockFile = findFile(folder, url, 'lock');
  const ownFile = `${lockFile}.${process.pid}`;

  mkdirSync(folder, { recursive: true });

  const holder = readHolder(lockFile);
  const isHeld = holder !== undefined && isRunning(holder);

  if (isHeld) {
    return { outcome: 'held', pid: holder };
  }

  // A link either makes the whole lock or fails, so no reader sees a lock without its process ID.
  writeFileSync(ownFile, String(process.pid));

  try {
    rmSync(lockFile, { force: true });
    linkSync(ownFile, lockFile);
  } finally {
    rmSync(ownFile);
  }

  return {
    outcome: 'taken',
    release: () => {
      rmSync(lockFile, { force: true });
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

  return typeof value.name === 'string' && hasKnownState;
};

const isSnapshot = (value: unknown): value is Snapshot => {
  if (!isRecord(value)) {
    return false;
  }

  const hasKnownState =
    typeof value.state === 'string' && Object.hasOwn(pullRequestStates, value.state);

  const hasHead = typeof value.head === 'string' && typeof value.mergeState === 'string';
  const hasChecks = Array.isArray(value.checks) && value.checks.every(isCheckRow);
  const hasLists = isStringList(value.botsOnHead) && isStringList(value.activityIds);

  return [hasKnownState, hasHead, hasChecks, hasLists].every(Boolean);
};

const parseJson = (text: string, stateFile: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`the saved state in ${stateFile} is not JSON; delete the file to start again`);
  }
};

export const loadSnapshot = (folder: string, url: string): Snapshot | undefined => {
  const stateFile = findFile(folder, url, 'json');

  if (!existsSync(stateFile)) {
    return undefined;
  }

  const saved = parseJson(readFileSync(stateFile, 'utf8'), stateFile);

  if (!isSnapshot(saved)) {
    throw new Error(
      `the saved state in ${stateFile} is not a snapshot of a pull request; ` +
        'delete the file to start again',
    );
  }

  return saved;
};

// A rename replaces the file in one step, so a watcher that stops here leaves the earlier state.
export const saveSnapshot = (folder: string, url: string, snapshot: Snapshot): void => {
  const stateFile = findFile(folder, url, 'json');
  const temporaryFile = `${stateFile}.${process.pid}`;

  mkdirSync(folder, { recursive: true });
  writeFileSync(temporaryFile, JSON.stringify(snapshot));
  renameSync(temporaryFile, stateFile);
};
