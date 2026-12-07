import { describe, expect, test } from 'vitest';

import { GhExitError } from '../gh/gh.ts';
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
  test('passes gh-stack 0.3.0 when the Stacks API answers, and asks for one stack only', () => {
    const calls: string[][] = [];

    const problem = checkStackTools((ghArguments) => {
      calls.push(ghArguments);

      return fakeGh('gh stack version 0.3.0\n')(ghArguments);
    });

    expect(problem).toBeUndefined();

    expect(calls).toEqual([
      ['stack', '--version'],
      ['api', 'repos/{owner}/{repo}/stacks?per_page=1'],
    ]);
  });

  test.each(['0.10.0', '1.0.0', '0.3.1'])('passes gh-stack %s', (version) => {
    expect(checkStackTools(fakeGh(`gh stack version ${version}\n`))).toBeUndefined();
  });

  test.each(['0.2.9', '0.2.10', '0.0.1'])('stops on gh-stack %s, below 0.3.0', (version) => {
    expect(checkStackTools(fakeGh(`gh stack version ${version}\n`))).toBe(
      `gh-stack ${version} is older than 0.3.0; ${install}`,
    );
  });

  test('stops when gh-stack prints no release version, as a source build does', () => {
    expect(checkStackTools(fakeGh('gh stack version dev\n'))).toBe(
      `gh-stack prints no release version ('gh stack version dev'); ${install}`,
    );
  });

  test('stops when gh has no stack command', () => {
    const missing = new GhExitError('unknown command "stack" for "gh"', 1);

    expect(checkStackTools(fakeGh(missing))).toBe(`gh-stack is not installed; ${install}`);
  });

  test('stops when the Stacks API refuses, and names the step that turns stacks on', () => {
    const refused = new GhExitError('gh: Not Found (HTTP 404)', 1);

    expect(checkStackTools(fakeGh('gh stack version 0.3.0\n', refused))).toBe(
      'the Stacks API refused: gh: Not Found (HTTP 404); turn on stacked pull requests in the ' +
        "repository's settings",
    );
  });

  test('throws when gh cannot start, because that is a failed call and not a missing tool', () => {
    const notStarted = new GhExitError('gh: killed', null);

    expect(() => checkStackTools(fakeGh(notStarted))).toThrow('gh: killed');
  });
});
