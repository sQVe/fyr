import { Effect } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../core/git.ts';
import type { InstallPaths } from '../core/install/install.ts';
import type { Lock } from '../core/lock.ts';
import type { Gh } from '../core/pr/gh/gh.ts';
import { runGrantCommand } from './grant/grant.ts';
import { runInstallCommand } from './install.ts';
import { printLines, reportArgumentProblem } from './output.ts';
import { runPrCommand } from './pr/pr.ts';
import type { CliEffects } from './pr/pr.ts';
import { runReviewCommand } from './review/review.ts';

export const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr grant start <full-stop|full-send> --branch <branch> --task <text> --words <text>',
  '         --source <owner|schedule> (--dry-run | --sha256 <digest>)',
  '       fyr grant show [--branch <branch>] [--json]',
  '       fyr grant end --branch <branch> --token <token>',
  '       fyr review record --report <file> --base <commit> --head <commit> --from <commit>',
  '         --status <complete|incomplete> --findings <json-file>',
  '       fyr review verdicts --report <file> --verdicts <json-file>',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]',
  '         exits 4 when stack work cannot run',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr restack <pr> [--until <layer>] [--continue]',
  '         exits 1 when a layer is held or in conflict, and 2 when it cannot run',
  '       fyr pr feedback <pr> --json',
  '       fyr pr feedback publish <plan> (--dry-run | --sha256 <digest>)',
  '         exits 5 when the outcome of a write is unknown',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes> | --deadline <instant>]',
  '         exits 3 when the timeout or the deadline passes first',
  '       fyr pr merge <pr> --token <token>',
  '         exits 1 when it merges nothing, and 5 when the outcome is unknown',
  '',
].join('\n');

export const runCli = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: CliEffects,
): Effect.Effect<
  number,
  never,
  Gh | Git | FileSystem.FileSystem | Lock | SecureRandom.SecureRandom
> => {
  const [command, ...options] = cliArguments;

  if (command === undefined || command === '--help') {
    return printLines(usage).pipe(Effect.as(0));
  }

  if (command === 'install') {
    return runInstallCommand(options, paths, usage);
  }

  if (command === 'pr') {
    return runPrCommand(options, effects, usage);
  }

  if (command === 'grant') {
    return runGrantCommand(options, usage);
  }

  if (command === 'review') {
    return runReviewCommand(options, usage);
  }

  return reportArgumentProblem(`unknown command '${command}'`, usage);
};
