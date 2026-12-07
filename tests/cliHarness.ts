import { runCli } from '../src/cli/cli.ts';
import type { CliEffects } from '../src/cli/pr/pr.ts';
import type { RunGit } from '../src/core/git.ts';
import type { InstallPaths } from '../src/core/install/install.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import type { WaitEffects } from '../src/core/pr/wait/wait.ts';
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

const refuseLogFolder = (): string => {
  throw new Error('this command must not make a folder for logs');
};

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

export const runCliWith = (
  cliArguments: string[],
  paths: InstallPaths,
  effects: Partial<CliEffects>,
): CliResult => {
  let stdout = '';
  let stderr = '';

  const exitCode = runCli(
    cliArguments,
    {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    paths,
    {
      ...refuseWait,
      runGh: refuseGh,
      runGit: refuseGit,
      ghRepository: undefined,
      makeLogFolder: refuseLogFolder,
      ...effects,
    },
  );

  return { exitCode, stdout, stderr };
};

export const runCliTest = (
  cliArguments: string[],
  paths = unusedPaths,
  runGh = refuseGh,
): CliResult => runCliWith(cliArguments, paths, { runGh });

export const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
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
