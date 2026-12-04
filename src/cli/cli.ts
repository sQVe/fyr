#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { applyInstall, describePlan, planInstall } from '../core/install/install.ts';
import type { InstallPaths } from '../core/install/install.ts';

export interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

type InstallMode = 'write' | 'dryRun' | 'check';

const usage = 'Usage: fyr [--help]\n       fyr install [--dry-run | --check]\n';

const installModes = new Map<string, InstallMode>([
  ['--dry-run', 'dryRun'],
  ['--check', 'check'],
]);

const runInstallSteps = (mode: InstallMode, output: CliOutput, paths: InstallPaths): number => {
  const plan = planInstall(paths);

  output.stdout(`Source: ${paths.source}\n${describePlan(plan, paths.home)}`);

  if (plan.conflicts.length > 0) {
    output.stderr('fyr: install wrote nothing; move or remove each conflict, then run it again\n');

    return 1;
  }

  if (plan.actions.length === 0) {
    output.stdout('Nothing to change.\n');

    return 0;
  }

  if (mode === 'check') {
    output.stderr('fyr: the install is out of date; run `fyr install`\n');

    return 1;
  }

  if (mode === 'dryRun') {
    output.stdout('Dry run: wrote nothing.\n');

    return 0;
  }

  applyInstall(plan);
  output.stdout(`Made ${plan.actions.length} changes.\n`);

  return 0;
};

const runInstall = (mode: InstallMode, output: CliOutput, paths: InstallPaths): number => {
  try {
    return runInstallSteps(mode, output, paths);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    output.stderr(`fyr: install stopped: ${message}\n`);

    return 1;
  }
};

const rejectOption = (option: string, output: CliOutput): number => {
  output.stderr(`fyr: unknown option '${option}' for install\n${usage}`);

  return 2;
};

const runInstallCommand = (options: string[], output: CliOutput, paths: InstallPaths): number => {
  const [option, extraOption] = options;

  if (extraOption !== undefined) {
    return rejectOption(extraOption, output);
  }

  if (option === undefined) {
    return runInstall('write', output, paths);
  }

  if (option === '--help') {
    output.stdout(usage);

    return 0;
  }

  const mode = installModes.get(option);

  if (mode === undefined) {
    return rejectOption(option, output);
  }

  return runInstall(mode, output, paths);
};

export const runCli = (cliArguments: string[], output: CliOutput, paths: InstallPaths): number => {
  const [command, ...options] = cliArguments;

  if (command === undefined || command === '--help') {
    output.stdout(usage);

    return 0;
  }

  if (command === 'install') {
    return runInstallCommand(options, output, paths);
  }

  output.stderr(`fyr: unknown command '${command}'\n${usage}`);

  return 2;
};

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
  const source = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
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
