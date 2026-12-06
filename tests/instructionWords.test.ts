import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  countWords,
  findInstructionWordProblems,
  measureInstructionWords,
  parseRecordedWords,
} from './instructionWords.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const recordPath = fileURLToPath(new URL('instructionWords.json', import.meta.url));

const writeFile = (path: string, text: string): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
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
  test('counts each skill folder with its briefs and templates, and all rules together', () => {
    const root = makeTemporaryFolder('fyr-words-');

    writeFile(join(root, 'skills', 'pr', 'SKILL.md'), 'one two three');
    writeFile(join(root, 'skills', 'pr', 'templates', 'body.md'), 'four five');
    writeFile(join(root, 'skills', 'review', 'SKILL.md'), 'one');
    writeFile(join(root, 'skills', 'review', 'briefs', 'nested', 'finder.md'), 'two three');
    writeFile(join(root, 'rules', 'writing.md'), 'one two');
    writeFile(join(root, 'rules', 'checks.md'), 'three');

    expect(measureInstructionWords(root)).toEqual({
      rules: 3,
      'skills/pr': 5,
      'skills/review': 3,
    });
  });

  test('counts every file in a skill folder but only Markdown in rules', () => {
    const root = makeTemporaryFolder('fyr-words-');

    writeFile(join(root, 'skills', 'pr', 'SKILL.md'), 'one two');
    writeFile(join(root, 'skills', 'pr', 'templates', 'body.txt'), 'three four');
    writeFile(join(root, 'rules', 'writing.md'), 'one');
    writeFile(join(root, 'rules', 'notes.txt'), 'two three');

    expect(measureInstructionWords(root)).toEqual({ rules: 1, 'skills/pr': 4 });
  });

  test('skips hidden files and hidden folders', () => {
    const root = makeTemporaryFolder('fyr-words-');

    writeFile(join(root, 'skills', 'pr', 'SKILL.md'), 'one two');
    writeFile(join(root, 'skills', 'pr', '.SKILL.md.swp'), 'three');
    writeFile(join(root, 'skills', 'pr', '.cache', 'notes.md'), 'four');
    writeFile(join(root, 'rules', 'writing.md'), 'one');
    writeFile(join(root, 'rules', '.drafts', 'checks.md'), 'two');

    expect(measureInstructionWords(root)).toEqual({ rules: 1, 'skills/pr': 2 });
  });

  test('skips files at the top of skills', () => {
    const root = makeTemporaryFolder('fyr-words-');

    writeFile(join(root, 'skills', 'pr', 'SKILL.md'), 'one two');
    writeFile(join(root, 'skills', 'README.md'), 'three');
    writeFile(join(root, 'rules', 'writing.md'), 'one');

    expect(measureInstructionWords(root)).toEqual({ rules: 1, 'skills/pr': 2 });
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

  test('rejects a count that is not a whole number', () => {
    expect(() => parseRecordedWords('{"rules": "3"}')).toThrow(
      'tests/instructionWords.json must map each folder to a whole number of words',
    );
  });

  test.each(['[3]', 'null', '3', '{"rules": 3, "skills/pr": 2.5}', '{"rules": -1}'])(
    'rejects the record %s',
    (text) => {
      expect(() => parseRecordedWords(text)).toThrow(
        'tests/instructionWords.json must map each folder to a whole number of words',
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

test('the record matches the words in every skill folder and in rules', () => {
  const recorded = parseRecordedWords(readFileSync(recordPath, 'utf8'));

  expect(findInstructionWordProblems(recorded, measureInstructionWords(repositoryRoot))).toEqual(
    [],
  );
});
