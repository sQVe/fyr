import { spawnSync } from 'node:child_process';

import { describe, expect, test } from 'vitest';

import { processHasExited } from './process.ts';

describe('processHasExited', () => {
  test('is true for a process that has ended', () => {
    const ended = spawnSync(process.execPath, ['--version']);

    expect(processHasExited(ended.pid)).toBe(true);
  });

  test('is false for a process that runs', () => {
    expect(processHasExited(process.pid)).toBe(false);
  });

  test('is false for a process that another user may own', () => {
    expect(processHasExited(1)).toBe(false);
  });
});
