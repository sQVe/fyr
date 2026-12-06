import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export type WordCounts = Readonly<Record<string, number>>;

const recordName = 'tests/instructionWords.json';

export const countWords = (text: string): number => {
  return text.match(/\S+/g)?.length ?? 0;
};

const isMarkdown = (fileName: string): boolean => fileName.endsWith('.md');

const isAnyFile = (): boolean => true;

// Skip hidden files, such as editor swap files, so a local file Git does not track keeps the count.
const isHidden = (folder: string, path: string): boolean => {
  return relative(folder, path)
    .split(sep)
    .some((segment) => segment.startsWith('.'));
};

const countFolderWords = (folder: string, isCounted: (fileName: string) => boolean): number => {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && isCounted(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !isHidden(folder, path))
    .map((path) => countWords(readFileSync(path, 'utf8')))
    .reduce((total, words) => total + words, 0);
};

export const measureInstructionWords = (repositoryRoot: string): WordCounts => {
  const skillsFolder = join(repositoryRoot, 'skills');

  const skillNames = readdirSync(skillsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  const skillCounts = skillNames.map((name): [string, number] => [
    `skills/${name}`,
    countFolderWords(join(skillsFolder, name), isAnyFile),
  ]);

  return Object.fromEntries([
    ['rules', countFolderWords(join(repositoryRoot, 'rules'), isMarkdown)],
    ...skillCounts,
  ]);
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
