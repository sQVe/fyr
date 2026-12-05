import { describe, expect, test } from 'vitest';

import { readCurrentBranch, runGitProcess } from './git.ts';

describe('readCurrentBranch', () => {
  test('reads the branch that is checked out', () => {
    const calls: string[][] = [];

    const branch = readCurrentBranch((gitArguments) => {
      calls.push(gitArguments);

      return gitArguments[0] === 'rev-parse' ? 'false\n' : 'feat/pr-stack\n';
    });

    expect(calls).toEqual([
      ['rev-parse', '--is-bare-repository'],
      ['branch', '--show-current'],
    ]);

    expect(branch).toBe('feat/pr-stack');
  });

  test('keeps trailing whitespace that is part of the branch name', () => {
    expect(readCurrentBranch(() => 'topic\u00A0\n')).toBe('topic\u00A0');
    expect(readCurrentBranch(() => 'topic')).toBe('topic');
  });

  test('reads a bare repository as no branch, whatever its HEAD names', () => {
    const branch = readCurrentBranch((gitArguments) =>
      gitArguments[0] === 'rev-parse' ? 'true\n' : 'topic\n',
    );

    expect(branch).toBeUndefined();
  });

  test('reads a detached head as no branch', () => {
    expect(readCurrentBranch(() => '\n')).toBeUndefined();
  });
});

describe('runGitProcess', () => {
  test('runs git and returns its output', () => {
    expect(runGitProcess(['--version'])).toMatch(/^git version /u);
  });
});
