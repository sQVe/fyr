import { lstatSync } from 'node:fs';
import { join } from 'node:path';

import { followPath, isFolder } from './paths.ts';
import { readUtf8Text } from './utf8.ts';

export const findCodexInstructions = (codexHome: string): string => {
  const agents = join(codexHome, 'AGENTS.md');
  const overridePath = join(codexHome, 'AGENTS.override.md');

  if (!isFolder(codexHome)) {
    return agents;
  }

  if (lstatSync(overridePath, { throwIfNoEntry: false }) === undefined) {
    return agents;
  }

  const stats = followPath(overridePath);

  if (typeof stats === 'string' || !stats.isFile()) {
    return overridePath;
  }

  const text = readUtf8Text(overridePath);

  return text?.trim() === '' ? agents : overridePath;
};
