import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { resolveRealPath } from './paths.ts';
import type { InstallAction, InstallPlan } from './plan.ts';
import { readUtf8Text } from './utf8.ts';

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
