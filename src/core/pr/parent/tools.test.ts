import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGh } from '../../../../tests/ghService.ts';
import { GhCommandError } from '../gh/gh.ts';
import type { RunGh } from '../gh/gh.ts';
import { checkStackTools } from './tools.ts';

const install = 'run `gh extension install --force github/gh-stack`';

const fakeGh = (version: string | Error, stacks: string | Error = '[]'): RunGh => {
  return (ghArguments) => {
    const answer = ghArguments[0] === 'stack' ? version : stacks;

    if (answer instanceof Error) {
      throw answer;
    }

    return answer;
  };
};

describe('checkStackTools', () => {
  it.effect('passes gh-stack 0.3.0 when the Stacks API answers, and asks for one stack only', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const problem = yield* checkStackTools.pipe(
        withGh((ghArguments) => {
          calls.push(ghArguments);

          return fakeGh('gh stack version 0.3.0\n')(ghArguments);
        }),
      );

      expect(problem).toBeUndefined();

      expect(calls).toEqual([
        ['stack', '--version'],
        ['api', 'repos/{owner}/{repo}/stacks?per_page=1'],
      ]);
    }),
  );

  it.effect.each(['0.10.0', '1.0.0', '0.3.1'])('passes gh-stack %s', (version) =>
    Effect.gen(function* () {
      const problem = yield* checkStackTools.pipe(withGh(fakeGh(`gh stack version ${version}\n`)));

      expect(problem).toBeUndefined();
    }),
  );

  it.effect.each(['0.2.9', '0.2.10', '0.0.1'])('stops on gh-stack %s, below 0.3.0', (version) =>
    Effect.gen(function* () {
      const problem = yield* checkStackTools.pipe(withGh(fakeGh(`gh stack version ${version}\n`)));

      expect(problem).toBe(`gh-stack ${version} is older than 0.3.0; ${install}`);
    }),
  );

  it.effect('passes a gh-stack that prints no release version, as a source build does', () =>
    Effect.gen(function* () {
      const problem = yield* checkStackTools.pipe(withGh(fakeGh('gh stack version dev\n')));

      expect(problem).toBeUndefined();
    }),
  );

  it.effect('stops when gh has no stack command', () =>
    Effect.gen(function* () {
      const missing = new GhCommandError({
        message: 'unknown command "stack" for "gh"',
        exitStatus: 1,
      });

      const problem = yield* checkStackTools.pipe(withGh(fakeGh(missing)));

      expect(problem).toBe(`gh-stack is not installed; ${install}`);
    }),
  );

  it.effect('throws when gh stack fails for another reason, because gh-stack is installed', () =>
    Effect.gen(function* () {
      const failed = new GhCommandError({ message: 'gh-stack: cannot read config', exitStatus: 1 });
      const check = checkStackTools.pipe(withGh(fakeGh(failed)));
      const failure = yield* Effect.flip(check);

      expect(failure.message).toBe('gh stack --version failed: gh-stack: cannot read config');
    }),
  );

  it.effect('stops when the Stacks API answers 404, and names the step that turns stacks on', () =>
    Effect.gen(function* () {
      const refused = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });

      const problem = yield* checkStackTools.pipe(
        withGh(fakeGh('gh stack version 0.3.0\n', refused)),
      );

      expect(problem).toBe(
        'the repository has stacked pull requests turned off, as the Stacks API answers 404; turn ' +
          "them on in the repository's settings",
      );
    }),
  );

  it.effect.each([
    'gh: Forbidden (HTTP 403)',
    'gh: Server Error (HTTP 500)',
    'error connecting to api.github.com',
  ])('throws when the Stacks API call fails with %s', (message) =>
    Effect.gen(function* () {
      const failed = new GhCommandError({ message, exitStatus: 1 });
      const check = checkStackTools.pipe(withGh(fakeGh('gh stack version 0.3.0\n', failed)));
      const failure = yield* Effect.flip(check);

      expect(failure.message).toBe(`the Stacks API call failed: ${message}`);
    }),
  );

  test('throws when gh cannot start, because that is a failed call and not a missing tool', () => {
    const notStarted = new GhCommandError({ message: 'gh: killed', exitStatus: null });
    const check = checkStackTools.pipe(withGh(fakeGh(notStarted)));
    const failure = Effect.runSync(Effect.flip(check));

    expect(failure.message).toContain('gh: killed');
  });
});
