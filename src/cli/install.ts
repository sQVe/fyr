import { Console, Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import {
  applyInstall,
  describePlan,
  listPackageProblems,
  planInstall,
} from '../core/install/install.ts';
import type { InstallError, InstallPaths } from '../core/install/install.ts';
import { catchStops, reportArgumentProblem } from './output.ts';

type InstallMode = 'write' | 'dryRun' | 'check';

const installModes = new Map<string, InstallMode>([
  ['--dry-run', 'dryRun'],
  ['--check', 'check'],
]);

const runInstallSteps = (
  mode: InstallMode,
  paths: InstallPaths,
): Effect.Effect<number, InstallError | PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const plan = yield* planInstall(paths);
    const summary = `Source: ${paths.source}\n${describePlan(plan, paths.home)}`;

    yield* Console.log(summary.slice(0, -1));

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

const rejectOption = (option: string, usage: string): Effect.Effect<number> =>
  reportArgumentProblem(`unknown option '${option}' for install`, usage);

export const runInstallCommand = (
  options: string[],
  paths: InstallPaths,
  usage: string,
): Effect.Effect<number, never, FileSystem.FileSystem> => {
  const [option, extraOption] = options;

  if (extraOption !== undefined) {
    return rejectOption(extraOption, usage);
  }

  if (option === undefined) {
    return runInstall('write', paths);
  }

  if (option === '--help') {
    return Console.log(usage.slice(0, -1)).pipe(Effect.as(0));
  }

  const mode = installModes.get(option);

  if (mode === undefined) {
    return rejectOption(option, usage);
  }

  return runInstall(mode, paths);
};
