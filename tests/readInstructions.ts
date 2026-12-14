import { readFileSync } from 'node:fs';

export const readInstructions = (path: string): string => {
  const file = new URL(`../skills/${path}`, import.meta.url);

  return readFileSync(file, 'utf8').replaceAll(/\n +/gu, ' ');
};
