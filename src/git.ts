import { execFile } from 'node:child_process';
import path from 'node:path';
import { env } from 'node:process';

export interface GitOptions {
  cwd: string;
  environment?: NodeJS.ProcessEnv;
  input?: string;
}

export const environmentWithoutGitVariables = (): NodeJS.ProcessEnv => {
  const entries = Object.entries(env).filter(([name]) => !name.startsWith('GIT_'));

  return Object.fromEntries(entries);
};

export const withoutHooks = ['-c', 'core.hooksPath=/dev/null'];

const maxOutputBytes = 1_073_741_824;

export const runGit = (gitArguments: string[], options: GitOptions): Promise<string> => {
  const environment = options.environment ?? environmentWithoutGitVariables();
  const command = ['git', ...gitArguments].join(' ');

  if (typeof options.cwd !== 'string' || !path.isAbsolute(options.cwd)) {
    return Promise.reject(new Error(`${command} needs an absolute working directory`));
  }

  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      gitArguments,
      { cwd: options.cwd, env: environment, maxBuffer: maxOutputBytes },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() || error.message;

          reject(new Error(`${command} failed: ${detail}`, { cause: error }));

          return;
        }

        resolve(stdout.replace(/\n$/u, ''));
      },
    );

    child.stdin?.end(options.input ?? '');
  });
};
