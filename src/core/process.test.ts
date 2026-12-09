import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { it } from '@effect/vitest';
import { Console, Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import {
  CommandFailureError,
  hasErrorCode,
  makeWriteNowConsole,
  processHasExited,
  runCommand,
  sleepProcess,
  writeNow,
} from './process.ts';
import type { WriteEffects } from './process.ts';

interface ScriptedPipe {
  effects: WriteEffects;
  writes: [number, string][];
  taken: string[];
  sleeps: number[];
}

// A pipe that does not block. It answers each write with the next of `answers`: the count of bytes
// it takes, or the failure of the write. It records each write that it is offered, the text that
// it takes and each pause. A write past the end fails, so no test writes forever.
const scriptPipe = (answers: (number | Error)[]): ScriptedPipe => {
  const pipe: ScriptedPipe = {
    writes: [],
    taken: [],
    sleeps: [],
    effects: {
      write: (fileDescriptor, data) => {
        const answer = answers.shift();
        const offeredText = Buffer.from(data).toString();

        pipe.writes.push([fileDescriptor, offeredText]);

        if (answer === undefined) {
          throw new Error('the test has no answer for this write');
        }

        if (answer instanceof Error) {
          throw answer;
        }

        const takenBytes = Buffer.from(data.subarray(0, answer));

        pipe.taken.push(takenBytes.toString());

        return answer;
      },
      sleep: (milliseconds) => {
        pipe.sleeps.push(milliseconds);
      },
    },
  };

  return pipe;
};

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
  test('writes what a full pipe refused once the pipe takes it, after one pause', () => {
    const pipe = scriptPipe([4, fullPipe, 2, 100]);

    writeNow(1, 'Head: abc\n', pipe.effects);

    expect({ writes: pipe.writes, taken: pipe.taken, sleeps: pipe.sleeps }).toEqual({
      writes: [
        [1, 'Head: abc\n'],
        [1, ': abc\n'],
        [1, ': abc\n'],
        [1, 'abc\n'],
      ],
      taken: ['Head', ': ', 'abc\n'],
      sleeps: [10],
    });
  });

  test('passes on a failure that is no full pipe, without a pause, and writes no more', () => {
    const closedPipe = Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE' });
    const pipe = scriptPipe([4, closedPipe, 100]);

    expect(() => {
      writeNow(2, 'Head: abc\n', pipe.effects);
    }).toThrow(closedPipe);

    expect({ writes: pipe.writes, taken: pipe.taken, sleeps: pipe.sleeps }).toEqual({
      writes: [
        [2, 'Head: abc\n'],
        [2, ': abc\n'],
      ],
      taken: ['Head'],
      sleeps: [],
    });
  });

  test('writes nothing for an empty text', () => {
    const pipe = scriptPipe([]);

    writeNow(1, '', pipe.effects);

    expect(pipe.writes).toEqual([]);
  });

  test('writes the text to the file descriptor before it returns', () => {
    const file = join(makeTemporaryFolder('fyr-process-'), 'output');
    const fileDescriptor = openSync(file, 'w');

    writeNow(fileDescriptor, 'Head: abc\n', { write: writeSync, sleep: sleepProcess });

    expect(readFileSync(file, 'utf8')).toBe('Head: abc\n');
    closeSync(fileDescriptor);
  });

  test('writes all of a text that a pipe takes in parts, also while the pipe is full', async () => {
    const length = 400_000;
    const moduleUrl = new URL('process.ts', import.meta.url).href;

    // Reading `process.stdout` makes Node set the pipe to answer at once, as it is in the command.
    const script = [
      "import { writeSync } from 'node:fs';",
      `import { sleepProcess, writeNow } from ${JSON.stringify(moduleUrl)};`,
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

describe('makeWriteNowConsole', () => {
  it.effect(
    'writes a log line to stdout and an error line to stderr through a pipe that takes text in parts',
    () => {
      const pipe = scriptPipe([3, fullPipe, 100, 100]);
      const console = makeWriteNowConsole(pipe.effects);

      return Effect.gen(function* () {
        yield* Console.log('Ready:', 'ready');
        yield* Console.error('fyr: stopped');

        expect({ writes: pipe.writes, taken: pipe.taken }).toEqual({
          writes: [
            [1, 'Ready: ready\n'],
            [1, 'dy: ready\n'],
            [1, 'dy: ready\n'],
            [2, 'fyr: stopped\n'],
          ],
          taken: ['Rea', 'dy: ready\n', 'fyr: stopped\n'],
        });
      }).pipe(Effect.provideService(Console.Console, console));
    },
  );
});
