import type { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Snapshot } from '../events.ts';

// The calls of the file system that the store makes, each as `node:fs` has it.
export interface StoreFiles {
  existsSync: typeof existsSync;
  mkdirSync: typeof mkdirSync;
  readFileSync: typeof readFileSync;
  renameSync: typeof renameSync;
  writeFileSync: typeof writeFileSync;
}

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

// The node ID of a pull request names it across repositories and renames. An ID of the older
// format can hold a slash, and encoded it holds none.
const findStateFile = (folder: string, id: string): string =>
  join(folder, `${encodeURIComponent(id)}.json`);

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
  const stateFile = findStateFile(folder, id);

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
  const stateFile = findStateFile(folder, id);
  const temporaryFile = `${stateFile}.${process.pid}`;

  files.mkdirSync(folder, { recursive: true });
  files.writeFileSync(temporaryFile, JSON.stringify(snapshot));
  files.renameSync(temporaryFile, stateFile);
};
