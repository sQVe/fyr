import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import { processHasExited, sleepProcess, writeNow } from './process.ts';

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

describe('sleepProcess', () => {
  test('returns after the given time', () => {
    const start = performance.now();

    sleepProcess(25);

    expect(performance.now() - start).toBeGreaterThanOrEqual(24);
  });
});

describe('writeNow', () => {
  test('writes the text to the file descriptor before it returns', () => {
    const file = join(makeTemporaryFolder('fyr-process-'), 'output');
    const fileDescriptor = openSync(file, 'w');

    writeNow(fileDescriptor, 'Head: abc\n');

    expect(readFileSync(file, 'utf8')).toBe('Head: abc\n');
    closeSync(fileDescriptor);
  });

  test('writes all of a text that a pipe takes in parts, also while the pipe is full', async () => {
    const length = 400_000;
    const moduleUrl = new URL('process.ts', import.meta.url).href;

    // Reading `process.stdout` makes Node set the pipe to answer at once, as it is in the command.
    const script = [
      `import { writeNow } from ${JSON.stringify(moduleUrl)};`,
      'process.stdout.isTTY;',
      `writeNow(1, 'x'.repeat(${length}));`,
    ].join('\n');

    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });

    let received = 0;

    // The pipe fills while nothing reads it.
    await delay(300);

    for await (const chunk of child.stdout) {
      received += (chunk as Buffer).length;
    }

    expect(received).toBe(length);
  });
});
