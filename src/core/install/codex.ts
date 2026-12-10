import { join } from 'node:path';

import { Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { followPath, isFolder, lstatIfPresent } from './paths.ts';
import { readUtf8Text } from './utf8.ts';

export const findCodexInstructions = Effect.fn('findCodexInstructions')(function* (
  codexHome: string,
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem> {
  const agents = join(codexHome, 'AGENTS.md');
  const overridePath = join(codexHome, 'AGENTS.override.md');

  if (!(yield* isFolder(codexHome))) {
    return agents;
  }

  if ((yield* lstatIfPresent(overridePath)) === undefined) {
    return agents;
  }

  const info = yield* followPath(overridePath);

  if (typeof info === 'string' || info.type !== 'File') {
    return overridePath;
  }

  const text = yield* readUtf8Text(overridePath);

  return text?.trim() === '' ? agents : overridePath;
});
