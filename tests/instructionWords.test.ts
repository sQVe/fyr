import { describe, expect, test } from 'vitest';

import { countWords, findInstructionWordProblems, parseRecordedWords } from './instructionWords.ts';

describe('countWords', () => {
  test('counts words separated by any whitespace', () => {
    expect(countWords('  Read the\nfile,\tthen   stop.  ')).toBe(5);
  });

  test('counts no words in blank text', () => {
    expect(countWords(' \n ')).toBe(0);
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

  test('keeps a record key named __proto__', () => {
    const recorded = parseRecordedWords('{"__proto__": 3}');

    expect(Object.hasOwn(recorded, '__proto__')).toBe(true);
    expect(recorded['__proto__']).toBe(3);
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
