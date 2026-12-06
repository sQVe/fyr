import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunGit } from '../src/core/git.ts';

export type WordCounts = Readonly<Record<string, number>>;

const recordName = 'tests/instructionWords.json';

export const countWords = (text: string): number => {
  return text.match(/\S+/g)?.length ?? 0;
};

// Install links each Markdown file at the top of `rules/`, and every file in a skill folder.
const findInstructionGroup = (path: string): string | undefined => {
  if (/^rules\/[^/]+\.md$/.test(path)) {
    return 'rules';
  }

  const skillName = /^skills\/([^/]+)\/./.exec(path)?.[1];

  return skillName === undefined ? undefined : `skills/${skillName}`;
};

// Only tracked files count, so a local leftover such as an editor backup does not change the count.
export const measureInstructionWords = (repositoryRoot: string, runGit: RunGit): WordCounts => {
  const trackedPaths = runGit(['ls-files', '-z', '--', 'skills', 'rules'])
    .split('\0')
    .filter((path) => existsSync(join(repositoryRoot, path)));

  const counts: Record<string, number> = {};

  for (const path of trackedPaths) {
    const group = findInstructionGroup(path);

    if (group !== undefined) {
      counts[group] =
        (counts[group] ?? 0) + countWords(readFileSync(join(repositoryRoot, path), 'utf8'));
    }
  }

  return counts;
};

const isWordCounts = (value: unknown): value is WordCounts => {
  const isRecord = typeof value === 'object' && value !== null && !Array.isArray(value);

  return (
    isRecord && Object.values(value).every((words) => Number.isInteger(words) && Number(words) >= 0)
  );
};

export const parseRecordedWords = (text: string): WordCounts => {
  const parsed: unknown = JSON.parse(text);

  if (!isWordCounts(parsed)) {
    throw new Error(`${recordName} must map each folder to a whole number of words`);
  }

  return parsed;
};

const describeChange = (folder: string, recordedWords: number, actualWords: number): string => {
  const difference = actualWords - recordedWords;
  const direction = difference > 0 ? 'more' : 'fewer';

  return `${folder} has ${actualWords} words, ${Math.abs(difference)} ${direction} than the ${recordedWords} that ${recordName} records; record ${actualWords}`;
};

export const findInstructionWordProblems = (recorded: WordCounts, actual: WordCounts): string[] => {
  const problems: string[] = [];

  for (const [folder, actualWords] of Object.entries(actual)) {
    const recordedWords = recorded[folder];

    if (recordedWords === undefined) {
      problems.push(
        `${folder} has ${actualWords} words, and ${recordName} does not record it; record ${actualWords}`,
      );
    } else if (recordedWords !== actualWords) {
      problems.push(describeChange(folder, recordedWords, actualWords));
    }
  }

  for (const folder of Object.keys(recorded).filter((name) => !Object.hasOwn(actual, name))) {
    problems.push(`${recordName} records ${folder}, which does not exist; remove it`);
  }

  return problems;
};
