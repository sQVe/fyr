import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

import type { LockFiles } from '../src/core/pr/lock.ts';
import type { StoreFiles } from '../src/core/pr/wait/waitStore.ts';

export const storeFiles: StoreFiles & LockFiles = {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
};
