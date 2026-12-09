import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import type { RunGit } from '../src/core/git.ts';
import { runGitProcess } from '../src/core/git.ts';
import {
  findInstructionWordProblems,
  measureInstructionWords,
  parseRecordedWords,
} from './instructionWords.ts';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const recordPath = fileURLToPath(new URL('instructionWords.json', import.meta.url));

test('the record matches the words in every skill folder and in rules', () => {
  const recorded = parseRecordedWords(readFileSync(recordPath, 'utf8'));

  const runGit: RunGit = (gitArguments) => runGitProcess(['-C', repositoryRoot, ...gitArguments]);

  expect(
    findInstructionWordProblems(recorded, measureInstructionWords(repositoryRoot, runGit)),
  ).toEqual([]);
});
