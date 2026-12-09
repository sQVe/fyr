import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunGit } from '../src/core/git.ts';
import { hasErrorCode } from '../src/core/process.ts';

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

const isRegularFileEntry = (entry: string): boolean => /^100(644|755) /.test(entry);

// `ls-files --stage` prints one entry per conflict stage. A path counts only when every stage holds a
// regular file, so a side that made it a link keeps it out.
const listTrackedRegularFiles = (runGit: RunGit): string[] => {
  const entries = runGit(['ls-files', '-z', '--stage', '--', 'skills', 'rules']).split('\0');
  const isRegularByPath = new Map<string, boolean>();

  for (const entry of entries) {
    const path = /\t(.+)$/s.exec(entry)?.[1];

    if (path !== undefined) {
      isRegularByPath.set(path, (isRegularByPath.get(path) ?? true) && isRegularFileEntry(entry));
    }
  }

  return [...isRegularByPath].filter(([, isRegular]) => isRegular).map(([path]) => path);
};

// The working tree may differ from the index, such as a folder or a link where Git tracks a file.
const holdsRegularFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT') && !hasErrorCode(error, 'ENOTDIR')) {
      throw error;
    }

    return false;
  }
};

// Only tracked files count, so a local leftover such as an editor backup does not change the count.
// A tracked link counts nothing, even where the checkout writes it as a plain file.
export const measureInstructionWords = (repositoryRoot: string, runGit: RunGit): WordCounts => {
  const counts: Record<string, number> = {};

  for (const path of listTrackedRegularFiles(runGit)) {
    const group = findInstructionGroup(path);

    if (group !== undefined && holdsRegularFile(join(repositoryRoot, path))) {
      counts[group] =
        (counts[group] ?? 0) + countWords(readFileSync(join(repositoryRoot, path), 'utf8'));
    }
  }

  return counts;
};

const isWholeNumber = (value: unknown): boolean => Number.isInteger(value) && Number(value) >= 0;

const parseRecordJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    throw new Error(`${recordName} is not valid JSON: ${detail}`, { cause: error });
  }
};

export const parseRecordedWords = (text: string): WordCounts => {
  const parsed = parseRecordJson(text);
  const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);

  if (!isObject) {
    throw new Error(`${recordName} must be an object that maps each folder to its words`);
  }

  const counts: Record<string, number> = {};
  Object.setPrototypeOf(counts, null);

  for (const [folder, words] of Object.entries(parsed)) {
    if (!isWholeNumber(words)) {
      throw new Error(
        `${recordName} records ${folder} as ${JSON.stringify(words)}, which is not a whole number of words`,
      );
    }

    counts[folder] = Number(words);
  }

  return counts;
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
