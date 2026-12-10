import { Console, Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import {
  applyInstall,
  describePlan,
  listPackageProblems,
  planInstall,
} from '../core/install/install.ts';
import type { InstallError, InstallPaths } from '../core/install/install.ts';
import type { Command } from './options.ts';
import { catchStops, printLines } from './output.ts';

type InstallMode = 'write' | 'dryRun' | 'check';

const runInstallSteps = Effect.fn('runInstallSteps')(function* (
  mode: InstallMode,
  paths: InstallPaths,
): Effect.fn.Return<number, InstallError | PlatformError.PlatformError, FileSystem.FileSystem> {
  const plan = yield* planInstall(paths);
  const summary = `Source: ${paths.source}\n${describePlan(plan, paths.home)}`;

  yield* printLines(summary);

  if (plan.conflicts.length > 0) {
    yield* Console.error(
      'fyr: install wrote nothing; move or remove each conflict, then run it again',
    );

    return 1;
  }

  const packageProblems = mode === 'check' ? yield* listPackageProblems(paths.source) : [];

  for (const problem of packageProblems) {
    yield* Console.error(`fyr: ${problem}; run \`pnpm install\` in ${paths.source}`);
  }

  if (plan.actions.length === 0) {
    yield* Console.log('Nothing to change.');

    return packageProblems.length === 0 ? 0 : 1;
  }

  if (mode === 'check') {
    yield* Console.error('fyr: the install is out of date; run `fyr install`');

    return 1;
  }

  if (mode === 'dryRun') {
    yield* Console.log('Dry run: wrote nothing.');

    return 0;
  }

  yield* applyInstall(plan);
  yield* Console.log(`Made ${plan.actions.length} changes.`);

  return 0;
});

const runInstall = (
  mode: InstallMode,
  paths: InstallPaths,
): Effect.Effect<number, never, FileSystem.FileSystem> =>
  runInstallSteps(mode, paths).pipe(catchStops('install', { exitCode: 1 }));

const findMode = (flags: Set<string>): InstallMode => {
  if (flags.has('--check')) {
    return 'check';
  }

  return flags.has('--dry-run') ? 'dryRun' : 'write';
};

export const installCommand: Command<
  { paths: InstallPaths; usage: string },
  FileSystem.FileSystem
> = {
  spec: {
    name: 'install',
    options: [
      {
        oneOf: [{ name: '--dry-run' }, { name: '--check' }, { name: '--help' }],
        conflict: (second) => `unknown option '${second}' for install`,
      },
    ],
  },
  run: ({ flags }, { paths, usage }) => {
    if (flags.has('--help')) {
      return printLines(usage).pipe(Effect.as(0));
    }

    return runInstall(findMode(flags), paths);
  },
};
