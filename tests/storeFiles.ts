import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

import type { LockFiles } from '../src/core/lock.ts';

export const storeFiles: LockFiles = { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync };
