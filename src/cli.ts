#!/usr/bin/env node

// This file imports only `node:` modules, so a checkout without its packages can still say so.
import { realpathSync, writeSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const missingPackagePattern = /^Cannot find package '(?<name>[^']+)'/u;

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

const findMissingPackage = (error: unknown): string | undefined => {
  const isMissingModule =
    error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND';

  if (!isMissingModule) {
    return undefined;
  }

  return missingPackagePattern.exec(error.message)?.groups?.name;
};

const loadProgram = async (source: string) => {
  try {
    return await import('./program.ts');
  } catch (error) {
    const name = findMissingPackage(error);

    if (name === undefined) {
      throw error;
    }

    const message = `fyr: the package '${name}' is not installed; run \`pnpm install\` in ${source}\n`;

    // The exit code comes first, so it holds when stderr cannot take the message.
    process.exitCode = 2;

    try {
      writeSync(process.stderr.fd, message);
    } catch {
      // The exit code alone says it.
    }

    return undefined;
  }
};

if (isEntryPoint(process.argv[1])) {
  const source = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
  const program = await loadProgram(source);

  program?.runProgram(source);
}
