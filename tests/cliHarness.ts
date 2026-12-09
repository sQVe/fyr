import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect, Layer } from 'effect';
import type { FileSystem } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestConsole } from 'effect/testing';

import { runCli } from '../src/cli/cli.ts';
import type { CliEffects } from '../src/cli/pr/pr.ts';
import { Git } from '../src/core/git.ts';
import type { RunGit } from '../src/core/git.ts';
import type { InstallPaths } from '../src/core/install/install.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import type { WaitEffects } from '../src/core/pr/wait/wait.ts';
import { withGh } from './ghService.ts';
import { storeFiles } from './storeFiles.ts';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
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

export const refuseWait: Omit<WaitEffects, 'runGh'> = {
  sleep: () => {
    throw new Error('this command must not sleep');
  },
  now: () => {
    throw new Error('this command must not read the clock');
  },
  findStateFolder: () => {
    throw new Error('this command must not look for the state folder');
  },
  files: storeFiles,
};

const joinLines = (lines: readonly unknown[]): string =>
  lines.map((line) => `${String(line)}\n`).join('');

// Runs the CLI as an Effect, for a command that touches files, which does not run synchronously.
export const runCliEffect = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: Partial<CliEffects>,
): Effect.Effect<CliResult, never, FileSystem.FileSystem> => {
  let stdout = '';
  let stderr = '';

  const cliEffects: CliEffects = {
    ...refuseWait,
    runGh: refuseGh,
    runGit: refuseGit,
    ghRepository: undefined,
    temporaryFolder: missingTemporaryFolder,
    ...effects,
  };

  const output = {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: (text: string) => {
      stderr += text;
    },
  };

  const run = Effect.gen(function* () {
    const exitCode = yield* runCli(cliArguments, output, paths, cliEffects);
    const logLines = yield* TestConsole.logLines;
    const errorLines = yield* TestConsole.errorLines;

    return {
      exitCode,
      stdout: stdout + joinLines(logLines),
      stderr: stderr + joinLines(errorLines),
    };
  });

  const layers = Layer.mergeAll(TestConsole.layer, Git.layer, SecureRandom.layerWebCrypto);

  return run.pipe(withGh(cliEffects.runGh), Effect.provide(layers));
};

export const runCliWith = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: Partial<CliEffects>,
): CliResult => {
  const run = runCliEffect(cliArguments, paths, effects).pipe(Effect.provide(NodeFileSystem.layer));

  return Effect.runSync(run);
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
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]',
  '         exits 4 when stack work cannot run',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr feedback <pr> --json',
  '       fyr pr feedback publish <plan> (--dry-run | --sha256 <digest>)',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes>]',
  '         exits 3 when the timeout passes first',
  '',
].join('\n');
