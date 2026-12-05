#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { runCli } from './cli/cli.ts';
import { runGhProcess } from './core/pr/gh.ts';
import { findStateFolder, sleepProcess } from './core/pr/wait/wait.ts';

const findHarnessHome = (variable: string | undefined, defaultFolder: string): string => {
  const isSet = variable !== undefined && variable !== '';

  return isSet ? resolve(variable) : defaultFolder;
};

const isEntryPoint = (candidate: string | undefined) => {
  if (candidate === undefined) {
    return false;
  }

  try {
    return realpathSync(candidate) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
};

if (isEntryPoint(process.argv[1])) {
  const source = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
  const home = homedir();
  const claudeHome = findHarnessHome(process.env.CLAUDE_CONFIG_DIR, join(home, '.claude'));
  const codexHome = findHarnessHome(process.env.CODEX_HOME, join(home, '.codex'));

  process.exitCode = runCli(
    process.argv.slice(2),
    {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    },
    { home, source, claudeHome, codexHome },
    {
      runGh: runGhProcess,
      sleep: sleepProcess,
      findStateFolder: () => findStateFolder(process.cwd(), process.env),
    },
  );
}
