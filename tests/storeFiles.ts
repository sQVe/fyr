import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

import type { LockFiles } from '../src/core/lock.ts';
import type { StoreFiles } from '../src/core/pr/wait/store.ts';

export const storeFiles: StoreFiles & LockFiles = {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
};
