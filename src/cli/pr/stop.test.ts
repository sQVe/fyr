import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { TestConsole } from 'effect/testing';

import { GhCommandError, GhResponseError } from '../../core/pr/gh/gh.ts';
import { catchPrStops } from './stop.ts';

interface Stop {
  name: string;
  effect: Effect.Effect<number, GhCommandError | GhResponseError>;
  message: string;
}

const stopOf = (effect: Effect.Effect<number, GhCommandError | GhResponseError>) =>
  Effect.gen(function* () {
    const exitCode = yield* effect.pipe(catchPrStops('test'));
    const errorLines = yield* TestConsole.errorLines;

    return { exitCode, errorLines };
  }).pipe(Effect.provide(TestConsole.layer));

describe('catchPrStops', () => {
  it.effect.each<Stop>([
    {
      name: 'a gh failure',
      effect: Effect.fail(new GhCommandError({ message: 'gh: boom', exitStatus: 1 })),
      message: 'gh: boom',
    },
    {
      name: 'a response it cannot read',
      effect: Effect.fail(new GhResponseError({ message: 'gh returned output that is not JSON' })),
      message: 'gh returned output that is not JSON',
    },
    { name: 'a defect', effect: Effect.die(new Error('a bug')), message: 'a bug' },
  ])('stops with exit 2 and the message on $name', ({ effect, message }) =>
    Effect.gen(function* () {
      const result = yield* stopOf(effect);

      expect(result).toEqual({ exitCode: 2, errorLines: [`fyr: pr test stopped: ${message}`] });
    }),
  );

  it.effect('leaves the exit code of a command that succeeds', () =>
    Effect.gen(function* () {
      const result = yield* stopOf(Effect.succeed(1));

      expect(result).toEqual({ exitCode: 1, errorLines: [] });
    }),
  );
});
