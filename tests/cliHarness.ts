import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, Layer } from 'effect';
import type { FileSystem } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestConsole } from 'effect/testing';

import { runCli } from '../src/cli/cli.ts';
import type { CliEffects } from '../src/cli/pr/pr.ts';
import type { Git, RunGit } from '../src/core/git.ts';
import type { InstallPaths } from '../src/core/install/install.ts';
import { Lock } from '../src/core/lock.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { withGh } from './ghService.ts';
import { withGit } from './gitService.ts';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CliTestEffects extends CliEffects {
  runGh: RunGh;
}

export const unusedPaths: InstallPaths = {
  home: '/nonexistent/home',
  source: '/nonexistent/source',
  claudeHome: '/nonexistent/home/.claude',
  codexHome: '/nonexistent/home/.codex',
};

export const refuseGit: RunGit = () => {
  throw new Error('this command must not run git');
};

export const refuseGh: RunGh = () => {
  throw new Error('this command must not run gh');
};

// A folder that does not exist, so a command that must not write logs fails when it tries.
const missingTemporaryFolder = '/nonexistent/tmp';

export const withRefusingGit = <Value, Failure, Services>(
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<Value, Failure, Exclude<Services, Git>> => withGit(refuseGit)(effect);

// Runs `effect` with real files, a lock on them and a git service that refuses every call.
export const withCliServices = <Value, Failure, Services>(
  effect: Effect.Effect<Value, Failure, Services>,
): Effect.Effect<Value, Failure, Exclude<Exclude<Services, Git>, FileSystem.FileSystem | Lock>> =>
  effect.pipe(
    withRefusingGit,
    Effect.provide(Layer.provideMerge(Lock.layer, NodeFileSystem.layer)),
  );

// Effects that each refuse to run, for a command that must not reach them.
export const refusingEffects: CliTestEffects = {
  runGh: refuseGh,
  ghRepository: undefined,
  temporaryFolder: missingTemporaryFolder,
};

const joinLines = (lines: readonly unknown[]): string =>
  lines.map((line) => `${String(line)}\n`).join('');

// Runs fyr as `runCliWith` does, with the git and the files that the caller provides. The lock is
// made here, so that it takes the files of the caller.
export const runCliEffect = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: Partial<CliTestEffects>,
): Effect.Effect<CliResult, never, Git | FileSystem.FileSystem> => {
  const cliEffects: CliTestEffects = { ...refusingEffects, ...effects };

  const run = Effect.gen(function* () {
    const exitCode = yield* runCli(cliArguments, paths, cliEffects);
    const logLines = yield* TestConsole.logLines;
    const errorLines = yield* TestConsole.errorLines;

    return {
      exitCode,
      stdout: joinLines(logLines),
      stderr: joinLines(errorLines),
    };
  });

  const layers = Layer.mergeAll(
    TestConsole.layer,
    SecureRandom.layerWebCrypto,
    Layer.fresh(Lock.layer),
  );

  return run.pipe(withGh(cliEffects.runGh), Effect.provide(layers));
};

const runCliWith = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: Partial<CliTestEffects>,
): CliResult => {
  const run = runCliEffect(cliArguments, paths, effects);

  return Effect.runSync(withCliServices(run));
};

export const runCliTest = (
  cliArguments: string[],
  paths = unusedPaths,
  runGh = refuseGh,
): CliResult => runCliWith(cliArguments, paths, { runGh });

export const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr grant start <full-stop|full-send> --branch <branch> --task <text> --words <text>',
  '         --source <owner|schedule> (--dry-run | --sha256 <digest>)',
  '       fyr grant show [--branch <branch>] [--json]',
  '       fyr grant end --branch <branch> --token <token>',
  '       fyr review record --report <file> --base <commit> --head <commit> --from <commit> [--previous <file>]',
  '         --status <complete|incomplete> --independence <kept|lost> --findings <json-file>',
  '       fyr review verdicts --report <file> --verdicts <json-file>',
  '       fyr review status --base <commit> --head <commit>',
  '         exits 1 when the head needs a review round or a finding is not settled',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]',
  '         exits 4 when stack work cannot run',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr restack <pr> [--until <layer>] [--continue]',
  '         exits 1 when a layer is held or in conflict, and 2 when it cannot run',
  '       fyr pr publish <plan> [--token <token>] (--dry-run | --sha256 <digest>)',
  '         exits 5 when the outcome of a write is unknown',
  '       fyr pr feedback <pr> --json',
  '       fyr pr feedback publish <plan> (--dry-run | --sha256 <digest> | --approved-sha256 <digest>)',
  '         use --approved-sha256 after the owner accepts the drafts',
  '         exits 5 when the outcome of a write is unknown',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes> | --deadline <instant>]',
  '         exits 3 when the timeout or the deadline passes first',
  '       fyr pr merge <pr> --token <token>',
  '         exits 1 when it merges nothing, and 5 when the outcome is unknown',
  '',
].join('\n');
