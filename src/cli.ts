#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const usage = 'Usage: fyr [--help]\n';

export const runCli = (cliArguments: string[], output: CliOutput): number => {
  const [command] = cliArguments;

  if (command === undefined || command === '--help') {
    output.stdout(usage);

    return 0;
  }

  output.stderr(`fyr: unknown command '${command}'\n${usage}`);

  return 2;
};

const isEntryPoint = (candidate: string | undefined): boolean => {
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
  process.exitCode = runCli(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}
