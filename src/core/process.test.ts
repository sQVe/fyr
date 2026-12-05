import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import { hasErrorCode, processHasExited, sleepProcess, writeNow } from './process.ts';

// A pipe that does not block. It answers each write with the next of `answers`: the count of bytes
// it takes, or the failure of the write. Without an answer, the write goes to the real file.
const scriptedPipe = vi.hoisted(() => {
  const answers: (number | Error)[] = [];
  const taken: string[] = [];

  return { answers, taken };
});

vi.mock(import('node:fs'), async (importOriginal) => {
  const original = await importOriginal();

  const writeToPipe = (fileDescriptor: number, data: Uint8Array): number => {
    const answer = scriptedPipe.answers.shift();

    if (answer === undefined) {
      return original.writeSync(fileDescriptor, data);
    }

    if (answer instanceof Error) {
      throw answer;
    }

    const takenBytes = Buffer.from(data.subarray(0, answer));

    scriptedPipe.taken.push(takenBytes.toString());

    return answer;
  };

  return { ...original, writeSync: writeToPipe as typeof original.writeSync };
});

const fullPipe = Object.assign(new Error('EAGAIN: resource temporarily unavailable, write'), {
  code: 'EAGAIN',
});

describe('hasErrorCode', () => {
  test.each([
    { name: 'an error with the code', error: fullPipe, expected: true },
    { name: 'an error with another code', error: fullPipe, code: 'ENOENT', expected: false },
    { name: 'an error without a code', error: new Error('EAGAIN'), expected: false },
    {
      name: 'an object with the code that is no error',
      error: { code: 'EAGAIN' },
      expected: false,
    },
    { name: 'a text', error: 'EAGAIN', expected: false },
    { name: 'nothing', error: undefined, expected: false },
  ])('is $expected for $name', ({ error, code = 'EAGAIN', expected }) => {
    expect(hasErrorCode(error, code)).toBe(expected);
  });
});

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
  afterEach(() => {
    scriptedPipe.answers.length = 0;
    scriptedPipe.taken.length = 0;
  });

  test('writes what a full pipe refused once the pipe takes it, after a pause', () => {
    scriptedPipe.answers.push(4, fullPipe, 2, 100);

    const start = performance.now();

    writeNow(1, 'Head: abc\n');

    expect(scriptedPipe.taken).toEqual(['Head', ': ', 'abc\n']);
    expect(performance.now() - start).toBeGreaterThanOrEqual(9);
  });

  test('passes on a failure that is no full pipe, and writes no more', () => {
    const closedPipe = Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE' });
    scriptedPipe.answers.push(4, closedPipe, 100);

    expect(() => {
      writeNow(1, 'Head: abc\n');
    }).toThrow(closedPipe);

    expect(scriptedPipe.taken).toEqual(['Head']);
  });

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
