import process from 'node:process';

import { Effect } from 'effect';
import { afterEach, describe, expect, test } from 'vitest';

import { withDefaultSignals } from './program.ts';

const callerListener = () => {};
const runtimeListener = () => {};

afterEach(() => {
  process.removeListener('SIGTERM', callerListener);
  process.removeListener('SIGTERM', runtimeListener);
});

describe('withDefaultSignals', () => {
  test('keeps the listeners that were there before the runtime started, and restores its own after', () => {
    process.on('SIGTERM', callerListener);

    const callerListeners = new Set(process.listeners('SIGTERM'));

    process.on('SIGTERM', runtimeListener);

    const during = Effect.runSync(
      withDefaultSignals(
        Effect.sync(() => process.listeners('SIGTERM')),
        callerListeners,
      ),
    );

    const after = process.listeners('SIGTERM');

    expect({
      keptCaller: during.includes(callerListener),
      keptRuntime: during.includes(runtimeListener),
      restoredRuntime: after.includes(runtimeListener),
      afterCount: after.filter((listener) => listener === callerListener).length,
    }).toEqual({ keptCaller: true, keptRuntime: false, restoredRuntime: true, afterCount: 1 });
  });
});
