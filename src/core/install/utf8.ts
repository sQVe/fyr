import { readFileSync } from 'node:fs';

export const readUtf8Text = (path: string): string | undefined => {
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');

  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
};
