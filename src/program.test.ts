import process from 'node:process';

import { it } from '@effect/vitest';
import { Effect, Exit } from 'effect';
import { afterEach, describe, expect } from 'vitest';

import { withDefaultSignals } from './program.ts';

const callerListener = () => {};
const runtimeListener = () => {};

afterEach(() => {
  process.removeListener('SIGTERM', callerListener);
  process.removeListener('SIGTERM', runtimeListener);
});

const installListeners = () => {
  process.on('SIGTERM', callerListener);

  const callerListeners = new Set(process.listeners('SIGTERM'));

  process.on('SIGTERM', runtimeListener);

  return callerListeners;
};

const countCallerListeners = () =>
  process.listeners('SIGTERM').filter((listener) => listener === callerListener).length;

describe('withDefaultSignals', () => {
  it.effect(
    'keeps the listeners that were there before the runtime started, and restores its own after',
    () =>
      Effect.gen(function* () {
        const callerListeners = installListeners();

        const during = yield* withDefaultSignals(
          Effect.sync(() => process.listeners('SIGTERM')),
          callerListeners,
        );

        const after = process.listeners('SIGTERM');

        expect({
          keptCaller: during.includes(callerListener),
          keptRuntime: during.includes(runtimeListener),
          restoredRuntime: after.includes(runtimeListener),
          afterCount: countCallerListeners(),
        }).toEqual({ keptCaller: true, keptRuntime: false, restoredRuntime: true, afterCount: 1 });
      }),
  );

  it.effect('restores the runtime listeners when the command dies', () =>
    Effect.gen(function* () {
      const callerListeners = installListeners();

      const command = withDefaultSignals(Effect.die('broken'), callerListeners);
      const exit = yield* Effect.exit(command);
      const after = process.listeners('SIGTERM');

      expect({
        died: Exit.hasDies(exit),
        restoredRuntime: after.includes(runtimeListener),
        afterCount: countCallerListeners(),
      }).toEqual({ died: true, restoredRuntime: true, afterCount: 1 });
    }),
  );
});
