#!/usr/bin/env node

import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { runCli } from './cli/cli.ts';
import { runGitProcess } from './core/git.ts';
import { runGhProcess } from './core/pr/gh/gh.ts';
import { findStateFolder } from './core/pr/wait/wait.ts';
import { sleepProcess, writeNow } from './core/process.ts';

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

  const writeEffects = { write: writeSync, sleep: sleepProcess };

  process.exitCode = runCli(
    process.argv.slice(2),
    {
      stdout: (text) => {
        writeNow(process.stdout.fd, text, writeEffects);
      },
      stderr: (text) => {
        writeNow(process.stderr.fd, text, writeEffects);
      },
    },
    { home, source, claudeHome, codexHome },
    {
      runGh: runGhProcess,
      runGit: runGitProcess,
      ghRepository: process.env.GH_REPO,
      makeLogFolder: () => mkdtempSync(join(tmpdir(), 'fyr-pr-feedback-')),
      sleep: sleepProcess,
      now: () => performance.now(),
      findStateFolder: () => findStateFolder(process.cwd(), process.env),
      files: {
        existsSync,
        linkSync,
        mkdirSync,
        readFileSync,
        renameSync,
        rmSync,
        writeFileSync,
      },
    },
  );
}
