import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { gitEnvironment, runGitIn } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const hookPath = fileURLToPath(new URL('../.vite-hooks/pre-commit', import.meta.url));

const writeScript = (path: string, text: string): void => {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
};

// The stand-in `mise` runs its command. The stand-in `pnpm` records the files Git tracks, the files in
// the folder where the check would run, and the text of the tracked file there. `find` lists names
// the same way in every environment, unlike `ls`.
const makeStandInTools = (folder: string): string => {
  const toolFolder = join(folder, 'bin');

  mkdirSync(toolFolder);
  writeScript(join(toolFolder, 'mise'), '#!/bin/sh\nshift 2\nexec "$@"\n');

  writeScript(
    join(toolFolder, 'pnpm'),
    '#!/bin/sh\n{ git ls-files; find . -mindepth 1 -maxdepth 1 | LC_ALL=C sort; cat tracked.md; } > "$FYR_HOOK_RECORD"\n',
  );

  return toolFolder;
};

test('the check runs in a snapshot that sees the tracked files of a plain clone', () => {
  const folder = makeTemporaryFolder('fyr-hook-');
  const repository = join(folder, 'repository');
  const recordPath = join(folder, 'tracked.txt');
  const runGit = runGitIn(repository);

  mkdirSync(join(repository, '.hooks'), { recursive: true });
  runGit(['init', '--quiet']);
  writeFileSync(join(repository, 'tracked.md'), 'one\n');
  runGit(['add', 'tracked.md']);
  runGit(['commit', '--quiet', '-m', 'one']);

  copyFileSync(hookPath, join(repository, '.hooks', 'pre-commit'));
  chmodSync(join(repository, '.hooks', 'pre-commit'), 0o755);
  runGit(['config', 'core.hooksPath', '.hooks']);

  writeFileSync(join(repository, 'tracked.md'), 'two\n');
  runGit(['add', 'tracked.md']);
  writeFileSync(join(repository, 'tracked.md'), 'unstaged\n');
  writeFileSync(join(repository, 'untracked.md'), 'three\n');

  const toolFolder = makeStandInTools(folder);

  const result = spawnSync('git', ['commit', '--quiet', '-m', 'two'], {
    cwd: repository,
    env: {
      ...gitEnvironment,
      GIT_INDEX_FILE: '.git/index',
      FYR_HOOK_RECORD: recordPath,
      PATH: `${toolFolder}:${process.env['PATH'] ?? ''}`,
    },
    encoding: 'utf8',
  });

  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  // The snapshot holds the staged text of the tracked file and the link to `node_modules`, and no
  // untracked file.
  expect(readFileSync(recordPath, 'utf8')).toBe('tracked.md\n./node_modules\n./tracked.md\ntwo\n');
});
