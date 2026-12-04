#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { runCli } from './cli/cli.ts';

const findCodexHome = (codexHomeVariable: string | undefined, home: string): string => {
  const isSet = codexHomeVariable !== undefined && codexHomeVariable !== '';

  return isSet ? resolve(codexHomeVariable) : join(home, '.codex');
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
  const codexHome = findCodexHome(process.env.CODEX_HOME, home);

  process.exitCode = runCli(
    process.argv.slice(2),
    {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    },
    { home, source, codexHome },
  );
}
