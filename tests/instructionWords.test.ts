import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import type { RunGit } from '../src/core/git.ts';
import { CommandFailureError } from '../src/core/process.ts';
import {
  countWords,
  findInstructionWordProblems,
  measureInstructionWords,
  parseRecordedWords,
} from './instructionWords.ts';
import { runGitIn } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const writeFile = (path: string, text: string): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};

const mergeWithConflict = (runGit: RunGit, path: string): void => {
  expect(() => runGit(['merge', '--quiet', 'other'])).toThrow(CommandFailureError);
  expect(runGit(['ls-files', '--unmerged', '--', path])).not.toBe('');
};

const commitOnBothSides = (
  repository: string,
  path: string,
  sides: { ours: string; theirs: string },
): void => {
  const runGit = runGitIn(repository);

  const commitText = (text: string, message: string): void => {
    writeFile(join(repository, path), text);
    runGit(['add', '--', path]);
    runGit(['commit', '--quiet', '-m', message]);
  };

  runGit(['commit', '--quiet', '-m', 'base']);
  runGit(['switch', '--quiet', '-c', 'other']);
  commitText(sides.theirs, 'other');
  runGit(['switch', '--quiet', '-']);
  commitText(sides.ours, 'main');
};

const makeInstructionRepository = (trackedFiles: Record<string, string>): string => {
  const repository = makeTemporaryFolder('fyr-words-');
  const runGit = runGitIn(repository);

  runGit(['init', '--quiet']);

  for (const [path, text] of Object.entries(trackedFiles)) {
    writeFile(join(repository, path), text);
  }

  runGit(['add', '--', ...Object.keys(trackedFiles)]);

  return repository;
};

describe('countWords', () => {
  test('counts words separated by any whitespace', () => {
    expect(countWords('  Read the\nfile,\tthen   stop.  ')).toBe(5);
  });

  test('counts no words in blank text', () => {
    expect(countWords(' \n ')).toBe(0);
  });
});

describe('measureInstructionWords', () => {
  test('counts each skill folder with its briefs and templates, and the rules', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two three',
      'skills/pr/templates/body.md': 'four five',
      'skills/review/SKILL.md': 'one',
      'skills/review/briefs/nested/finder.md': 'two three',
      'rules/writing.md': 'one two',
      'rules/checks.md': 'three',
    });

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 3,
      'skills/pr': 5,
      'skills/review': 3,
    });
  });

  test('counts every tracked file in a skill folder, hidden ones included', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'skills/pr/templates/body.txt': 'three four',
      'skills/pr/.templates/body.md': 'five',
      'rules/writing.md': 'one',
    });

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 5,
    });
  });

  test('counts only Markdown at the top of rules, hidden names included', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one',
      'rules/writing.md': 'one',
      'rules/.extra.md': 'two three',
      'rules/notes.txt': 'four',
      'rules/examples/notes.md': 'five six seven',
      'rules/writing.md.bak': 'eight',
      'rules/skills/pr/notes.md': 'nine',
      'skills/pr/rules/notes.md': 'two',
    });

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 3,
      'skills/pr': 2,
    });
  });

  test('skips files Git does not track', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'rules/writing.md': 'one',
    });

    writeFile(join(repository, 'skills', 'pr', 'SKILL.md~'), 'three');
    writeFile(join(repository, 'skills', 'pr', '.SKILL.md.swp'), 'four');
    writeFile(join(repository, 'rules', 'draft.md'), 'two');
    mkdirSync(join(repository, 'skills', '.cache'));
    mkdirSync(join(repository, 'rules', '.cache'), { mode: 0 });

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 2,
    });
  });

  test('skips files at the top of skills', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'skills/README.md': 'three',
      'rules/writing.md': 'one',
    });

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 2,
    });
  });

  test('skips a tracked file that the working tree no longer holds', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'skills/pr/templates/body.md': 'three',
      'rules/writing.md': 'one',
    });

    rmSync(join(repository, 'skills', 'pr', 'templates', 'body.md'));

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 2,
    });
  });

  test('skips tracked links, to a file or to a folder', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'skills/pr/templates/body.md': 'three',
      'rules/writing.md': 'one',
    });

    symlinkSync('SKILL.md', join(repository, 'skills', 'pr', 'copy.md'));
    symlinkSync('templates', join(repository, 'skills', 'pr', 'shapes'));
    symlinkSync('writing.md', join(repository, 'rules', 'style.md'));
    runGitIn(repository)(['add', '--', 'skills/pr/copy.md', 'skills/pr/shapes', 'rules/style.md']);

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 3,
    });
  });

  test('skips a tracked link that the checkout wrote as a plain file', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'rules/writing.md': 'one',
    });

    const runGit = runGitIn(repository);

    writeFile(join(repository, 'skills', 'pr', 'copy.md'), 'SKILL.md');

    const blob = runGit(['hash-object', '-w', 'skills/pr/copy.md']).trim();

    runGit(['update-index', '--add', '--cacheinfo', `120000,${blob},skills/pr/copy.md`]);

    expect(measureInstructionWords(repository, runGit)).toEqual({
      rules: 1,
      'skills/pr': 2,
    });
  });

  test('skips a tracked file whose folder the working tree replaced with a file', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'skills/pr/templates/body.md': 'three',
      'rules/writing.md': 'one',
    });

    rmSync(join(repository, 'skills', 'pr', 'templates'), { recursive: true });
    writeFile(join(repository, 'skills', 'pr', 'templates'), 'four');

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 2,
    });
  });

  test('counts a file with a merge conflict once', () => {
    const repository = makeInstructionRepository({ 'skills/pr/SKILL.md': 'one' });
    const runGit = runGitIn(repository);

    commitOnBothSides(repository, 'skills/pr/SKILL.md', { ours: 'three', theirs: 'two' });
    mergeWithConflict(runGit, 'skills/pr/SKILL.md');
    writeFile(join(repository, 'skills', 'pr', 'SKILL.md'), 'four five');

    expect(measureInstructionWords(repository, runGit)).toEqual({ 'skills/pr': 2 });
  });

  test('rejects a tracked file it may not read', () => {
    const repository = makeInstructionRepository({ 'skills/pr/SKILL.md': 'one' });
    const folder = join(repository, 'skills', 'pr');

    chmodSync(folder, 0o000);

    try {
      expect(() => measureInstructionWords(repository, runGitIn(repository))).toThrow(/EACCES/);
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  test('counts an executable tracked file', () => {
    const repository = makeInstructionRepository({ 'skills/pr/SKILL.md': 'one' });
    const scriptPath = join(repository, 'skills', 'pr', 'run.sh');

    writeFile(scriptPath, 'two three');
    chmodSync(scriptPath, 0o755);
    runGitIn(repository)(['add', '--', 'skills/pr/run.sh']);

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({ 'skills/pr': 3 });
  });

  test.each([
    [
      'a folder',
      (path: string) => {
        mkdirSync(path);
      },
    ],
    [
      'a link to a folder',
      (path: string) => {
        symlinkSync('/', path);
      },
    ],
  ])('skips a tracked file the working tree replaced with %s', (_name, replace) => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'rules/writing.md': 'one',
      'rules/checks.md': 'two three',
    });

    rmSync(join(repository, 'rules', 'checks.md'));
    replace(join(repository, 'rules', 'checks.md'));

    expect(measureInstructionWords(repository, runGitIn(repository))).toEqual({
      rules: 1,
      'skills/pr': 2,
    });
  });

  test('skips a conflicted file that both sides made a link', () => {
    const repository = makeInstructionRepository({
      'skills/pr/SKILL.md': 'one two',
      'skills/pr/other.md': 'three',
      'skills/pr/copy.md': 'four',
    });

    const runGit = runGitIn(repository);
    const copyPath = join(repository, 'skills', 'pr', 'copy.md');

    const replaceWithLink = (target: string, branch: string): void => {
      rmSync(copyPath);
      symlinkSync(target, copyPath);
      runGit(['commit', '--quiet', '-am', branch]);
    };

    runGit(['commit', '--quiet', '-m', 'base']);
    runGit(['switch', '--quiet', '-c', 'other']);
    replaceWithLink('other.md', 'other');
    runGit(['switch', '--quiet', '-']);
    replaceWithLink('SKILL.md', 'main');

    mergeWithConflict(runGit, 'skills/pr/copy.md');

    expect(measureInstructionWords(repository, runGit)).toEqual({ 'skills/pr': 3 });
  });

  test('counts a file that both sides added, with a conflict, once', () => {
    const repository = makeInstructionRepository({ 'skills/pr/SKILL.md': 'one' });
    const runGit = runGitIn(repository);

    commitOnBothSides(repository, 'skills/pr/added.md', { ours: 'three', theirs: 'two' });
    mergeWithConflict(runGit, 'skills/pr/added.md');
    writeFile(join(repository, 'skills', 'pr', 'added.md'), 'four five');

    expect(measureInstructionWords(repository, runGit)).toEqual({ 'skills/pr': 3 });
  });
});

describe('parseRecordedWords', () => {
  test('reads a record of word counts', () => {
    expect(parseRecordedWords('{"rules": 3, "skills/pr": 5}')).toEqual({
      rules: 3,
      'skills/pr': 5,
    });
  });

  test('reads a count of zero', () => {
    expect(parseRecordedWords('{"skills/empty": 0}')).toEqual({ 'skills/empty': 0 });
  });

  test('rejects a record that is not valid JSON, and keeps the parse error', () => {
    let thrown: unknown;

    try {
      parseRecordedWords('{"rules": 3,}');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(String(thrown)).toContain('tests/instructionWords.json is not valid JSON:');
    expect(thrown instanceof Error && thrown.cause).toBeInstanceOf(SyntaxError);
  });

  test.each(['[3]', 'null', '3'])('rejects the record %s, which is not an object', (text) => {
    expect(() => parseRecordedWords(text)).toThrow(
      'tests/instructionWords.json must be an object that maps each folder to its words',
    );
  });

  test.each([
    ['{"rules": "3"}', 'rules', '"3"'],
    ['{"rules": 3, "skills/pr": 2.5}', 'skills/pr', '2.5'],
    ['{"rules": -1}', 'rules', '-1'],
  ])(
    'rejects the record %s, which holds a count that is not a whole number',
    (text, folder, value) => {
      expect(() => parseRecordedWords(text)).toThrow(
        `tests/instructionWords.json records ${folder} as ${value}, which is not a whole number of words`,
      );
    },
  );
});

describe('findInstructionWordProblems', () => {
  test('accepts counts that match the record', () => {
    expect(findInstructionWordProblems({ rules: 3 }, { rules: 3 })).toEqual([]);
  });

  test('rejects a folder that grew past its record', () => {
    expect(findInstructionWordProblems({ 'skills/pr': 5 }, { 'skills/pr': 7 })).toEqual([
      'skills/pr has 7 words, 2 more than the 5 that tests/instructionWords.json records; record 7',
    ]);
  });

  test('rejects a folder that shrank below its record', () => {
    expect(findInstructionWordProblems({ 'skills/pr': 5 }, { 'skills/pr': 4 })).toEqual([
      'skills/pr has 4 words, 1 fewer than the 5 that tests/instructionWords.json records; record 4',
    ]);
  });

  test('rejects a folder the record does not list', () => {
    expect(findInstructionWordProblems({}, { 'skills/new': 9 })).toEqual([
      'skills/new has 9 words, and tests/instructionWords.json does not record it; record 9',
    ]);
  });

  test('rejects a record key named after an object member', () => {
    expect(findInstructionWordProblems({ constructor: 1 }, { rules: 3 })).toContain(
      'tests/instructionWords.json records constructor, which does not exist; remove it',
    );
  });

  test('rejects a record for a folder that no longer exists', () => {
    expect(findInstructionWordProblems({ 'skills/old': 9 }, {})).toEqual([
      'tests/instructionWords.json records skills/old, which does not exist; remove it',
    ]);
  });
});
