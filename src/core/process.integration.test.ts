import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { makeEndedProcessId } from '../../tests/endedProcess.ts';
import { CommandFailureError, processHasExited, runCommand } from './process.ts';

describe('processHasExited', () => {
  test('is true for a process that has ended', () => {
    expect(processHasExited(makeEndedProcessId())).toBe(true);
  });
});

describe('writeNow', () => {
  test('writes all of a text that a pipe takes in parts, also while the pipe is full', async () => {
    const length = 400_000;
    const moduleUrl = new URL('process.ts', import.meta.url).href;

    const script = [
      "import { writeSync } from 'node:fs';",
      `import { sleepProcess, writeNow } from ${JSON.stringify(moduleUrl)};`,
      // Reading `process.stdout` makes Node set the pipe to answer at once, as it is in the command.
      'process.stdout.isTTY;',
      `writeNow(1, 'x'.repeat(${length}), { write: writeSync, sleep: sleepProcess });`,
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

describe('runCommand', () => {
  test('carries the exit status of a command that fails', () => {
    expect(() => runCommand('sh', ['-c', 'echo broken >&2; exit 1'])).toThrow(
      expect.objectContaining({ name: 'CommandFailureError', message: 'broken', exitStatus: 1 }),
    );
  });

  test('throws a plain error for a command a signal ended', () => {
    let caught: unknown;

    try {
      runCommand('sh', ['-c', 'kill -9 $$']);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(CommandFailureError);
  });

  test('names the signal that ended a command that printed nothing', () => {
    expect(() => runCommand('sh', ['-c', 'kill -TERM $$'])).toThrow(
      new Error('sh was ended by signal SIGTERM'),
    );
  });
});
