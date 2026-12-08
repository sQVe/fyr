import { describe, expect, test } from 'vitest';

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

  test('passes a gh-stack that prints no release version, as a source build does', () => {
    expect(checkStackTools(fakeGh('gh stack version dev\n'))).toBeUndefined();
  });

  test('stops when gh has no stack command', () => {
    const missing = new GhCommandError({
      message: 'unknown command "stack" for "gh"',
      exitStatus: 1,
    });

    expect(checkStackTools(fakeGh(missing))).toBe(`gh-stack is not installed; ${install}`);
  });

  test('throws when gh stack fails for another reason, because gh-stack is installed', () => {
    const failed = new GhCommandError({ message: 'gh-stack: cannot read config', exitStatus: 1 });

    expect(() => checkStackTools(fakeGh(failed))).toThrow(
      'gh stack --version failed: gh-stack: cannot read config',
    );
  });

  test('stops when the Stacks API answers 404, and names the step that turns stacks on', () => {
    const refused = new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 });

    expect(checkStackTools(fakeGh('gh stack version 0.3.0\n', refused))).toBe(
      'the repository has stacked pull requests turned off, as the Stacks API answers 404; turn ' +
        "them on in the repository's settings",
    );
  });

  test.each([
    'gh: Forbidden (HTTP 403)',
    'gh: Server Error (HTTP 500)',
    'error connecting to api.github.com',
  ])('throws when the Stacks API call fails with %s', (message) => {
    const failed = new GhCommandError({ message: message, exitStatus: 1 });

    expect(() => checkStackTools(fakeGh('gh stack version 0.3.0\n', failed))).toThrow(
      `the Stacks API call failed: ${message}`,
    );
  });

  test('throws when gh cannot start, because that is a failed call and not a missing tool', () => {
    const notStarted = new GhCommandError({ message: 'gh: killed', exitStatus: null });

    expect(() => checkStackTools(fakeGh(notStarted))).toThrow('gh: killed');
  });
});
