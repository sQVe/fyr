import type { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { hasErrorCode, processHasExited } from '../process.ts';

// The calls of the file system that the lock makes, each as `node:fs` has it.
export interface LockFiles {
  linkSync: typeof linkSync;
  mkdirSync: typeof mkdirSync;
  readFileSync: typeof readFileSync;
  rmSync: typeof rmSync;
  writeFileSync: typeof writeFileSync;
}

export type LockResult =
  | { outcome: 'taken'; release: () => void }
  | { outcome: 'held'; pid: number };

const processIdPattern = /^[1-9]\d*$/u;

// Node refuses to ask about a process ID past this one, so no process has a higher one.
const largestProcessId = 2_147_483_647;

// The node ID of a pull request names it across repositories and renames. An ID of the older
// format can hold a slash, and encoded it holds none.
const findLockFile = (folder: string, id: string): string =>
  join(folder, `${encodeURIComponent(id)}.lock`);

const readLock = (lockFile: string, files: LockFiles): string | undefined => {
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
// fails, so no reader sees a lock without its process ID, and no process replaces the lock of
// another.
const makeLock = (lockFile: string, files: LockFiles): boolean => {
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

const releaseLock = (lockFile: string, files: LockFiles): void => {
  const isOwnLock = readLock(lockFile, files) === String(process.pid);

  if (isOwnLock) {
    files.rmSync(lockFile, { force: true });
  }
};

const removeStaleLock = (lockFile: string, files: LockFiles): void => {
  const content = readLock(lockFile, files);

  if (content !== undefined && findHolder(content) === undefined) {
    files.rmSync(lockFile, { force: true });
  }
};

const takeFileLock = (lockFile: string, files: LockFiles): LockResult => {
  const content = readLock(lockFile, files);
  const holder = content === undefined ? undefined : findHolder(content);

  if (holder !== undefined) {
    return { outcome: 'held', pid: holder };
  }

  if (content !== undefined) {
    // A competing taker can replace the stale file before recovery starts. Read it again while
    // holding the recovery lock, so another taker cannot replace it between the read and removal.
    const recovery = takeFileLock(`${lockFile}.recovery`, files);

    if (recovery.outcome === 'held') {
      return recovery;
    }

    try {
      removeStaleLock(lockFile, files);
    } finally {
      recovery.release();
    }
  }

  // Another process made the lock since the look above, so the next look finds its holder.
  if (!makeLock(lockFile, files)) {
    return takeFileLock(lockFile, files);
  }

  return {
    outcome: 'taken',
    release: () => {
      releaseLock(lockFile, files);
    },
  };
};

// Takes the lock of one pull request in `folder`. One process at a time holds it.
export const takeLock = (folder: string, id: string, files: LockFiles): LockResult => {
  const lockFile = findLockFile(folder, id);

  files.mkdirSync(folder, { recursive: true });

  return takeFileLock(lockFile, files);
};
