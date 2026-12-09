import type { Stats } from 'node:fs';
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

export type ExistingEntry =
  | { kind: 'missing' }
  | { kind: 'link'; written: string; target: string; exists: boolean }
  | { kind: 'folder' }
  | { kind: 'file' };

export const listEntryNames = (folder: string): string[] => {
  return existsSync(folder) ? readdirSync(folder) : [];
};

// For ownership checks, pass normalized paths and a non-root folder with no trailing separator.
export const isInside = (path: string, folder: string): boolean =>
  path.startsWith(`${folder}${sep}`);

const isErrorCode = (error: unknown, code: string): boolean => {
  return error instanceof Error && 'code' in error && error.code === code;
};

export const followPath = (path: string): Stats | 'missing' | 'loop' => {
  try {
    return statSync(path, { throwIfNoEntry: false }) ?? 'missing';
  } catch (error) {
    if (isErrorCode(error, 'ELOOP')) {
      return 'loop';
    }

    throw error;
  }
};

export const isFolder = (path: string): boolean => {
  const stats = followPath(path);

  return typeof stats !== 'string' && stats.isDirectory();
};

const readLinkTarget = (path: string): string => {
  return resolve(realpathSync.native(dirname(path)), readlinkSync(path));
};

export const readEntry = (path: string): ExistingEntry => {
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

export const findPathKindProblem = (
  path: string,
  needed: 'folder' | 'file',
): string | undefined => {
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

// A path that does not exist yet resolves through its nearest existing parent, so two paths that
// will name one file share a key before either exists.
export const resolveRealPath = (path: string): string => {
  if (existsSync(path)) {
    return realpathSync.native(path);
  }

  const parent = dirname(path);

  return parent === path ? path : join(resolveRealPath(parent), basename(path));
};
