import { it } from '@effect/vitest';
import { Effect, Exit, Result } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { pullRequestUrl } from '../../../../tests/pullRequestResponse.ts';
import { listenForEvents, listenForEventsSync } from './listen.ts';
import { GhCommandError } from './process.ts';

const listenCall = [
  'event',
  'listen',
  '--resource',
  pullRequestUrl,
  '--event',
  [
    'com.github.pull_request.review.submitted.v1',
    'com.github.pull_request.state.changed.v1',
    'com.github.pull_request.head.changed.v1',
    'com.github.pull_request.merge_conflict.v1',
    'com.github.pull_request.check_suite.status.changed.v1',
  ].join(','),
  '--timeout',
  '60s',
];

const eventOutput = '{"type":"com.github.pull_request.head.changed.v1"}\n';

describe('listenForEvents', () => {
  it.effect('asks gh to wait for the next event of the pull request, up to the timeout', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const result = yield* listenForEvents(pullRequestUrl, 60).pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return eventOutput;
        }),
      );

      expect({ calls, result }).toEqual({ calls: [listenCall], result: { outcome: 'event' } });
    }),
  );

  it.effect.each([
    {
      name: 'a timeout when gh exits with status 8',
      failure: new GhCommandError({ message: 'Timed out waiting for events.', exitStatus: 8 }),
      result: { outcome: 'timeout' },
    },
    {
      name: 'a failure with its message when gh exits with another status',
      failure: new GhCommandError({ message: 'unknown command "event"', exitStatus: 1 }),
      result: { outcome: 'failed', message: 'unknown command "event"' },
    },
    {
      name: 'a failure with its message when gh did not run to the end',
      failure: new GhCommandError({ message: 'gh could not start', exitStatus: null }),
      result: { outcome: 'failed', message: 'gh could not start' },
    },
  ])('reports $name', ({ failure, result }) =>
    Effect.gen(function* () {
      const listened = yield* listenForEvents(pullRequestUrl, 60).pipe(
        withGh(() => {
          throw failure;
        }),
      );

      expect(listened).toEqual(result);
    }),
  );

  it.effect('dies on a throw that is no gh failure', () =>
    Effect.gen(function* () {
      const bug = new TypeError('cannot read properties of undefined');

      const listening = listenForEvents(pullRequestUrl, 60).pipe(
        withGh(() => {
          throw bug;
        }),
      );

      const exit = yield* Effect.exit(listening);

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }),
  );
});

describe('listenForEventsSync', () => {
  test('listens for an event through runGh', () => {
    const calls: string[][] = [];

    const result = listenForEventsSync(pullRequestUrl, 60, (ghArguments) => {
      calls.push(ghArguments);

      return eventOutput;
    });

    expect({ calls, result }).toEqual({ calls: [listenCall], result: { outcome: 'event' } });
  });
});
