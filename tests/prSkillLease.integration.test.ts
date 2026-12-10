import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { gitEnvironment, runGitIn } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const skillPath = fileURLToPath(new URL('../skills/pr/SKILL.md', import.meta.url));

const leaseCommandPattern = /`(git ls-remote [^`]+)`/u;

// The command that the pr skill gives for the remote head, which `fyr pr publish` takes as the lease
// of its push.
const readLeaseCommand = (): string => {
  const command = leaseCommandPattern.exec(readFileSync(skillPath, 'utf8'))?.[1] ?? '';

  return command.replaceAll(/\s+/gu, ' ');
};

// A checkout whose `origin` fetches from one bare repository and pushes to another.
const makeCheckout = () => {
  const checkout = makeTemporaryFolder('fyr-lease-');
  const fetched = makeTemporaryFolder('fyr-lease-fetch-');
  const pushed = makeTemporaryFolder('fyr-lease-push-');
  const git = runGitIn(checkout);

  git(['init', '--quiet', '--initial-branch=main']);
  git(['commit', '--quiet', '--allow-empty', '-m', 'one']);

  for (const folder of [fetched, pushed]) {
    git(['init', '--quiet', '--bare', folder]);
  }

  git(['remote', 'add', 'origin', fetched]);
  git(['remote', 'set-url', '--push', 'origin', pushed]);

  return { checkout, git, fetched, pushed };
};

// What the command prints for the branch `topic` of `origin`.
const readLease = (checkout: string): string => {
  const command = readLeaseCommand()
    .replaceAll('<remote>', 'origin')
    .replaceAll('<branch>', 'topic');

  const result = spawnSync('sh', ['-c', command], {
    cwd: checkout,
    env: gitEnvironment,
    encoding: 'utf8',
  });

  return result.stdout;
};

test('the pr skill reads the remote head from the push URL of the remote', () => {
  const { checkout, git, fetched, pushed } = makeCheckout();

  git(['push', '--quiet', fetched, 'HEAD:refs/heads/topic']);
  git(['commit', '--quiet', '--allow-empty', '-m', 'two']);
  git(['push', '--quiet', pushed, 'HEAD:refs/heads/topic']);

  const head = git(['rev-parse', 'HEAD']).trim();

  expect(readLease(checkout)).toBe(`${head}\n`);
});

test('the pr skill reads no remote head from a branch that only ends in its name', () => {
  const { checkout, git, pushed } = makeCheckout();

  git(['push', '--quiet', pushed, 'HEAD:refs/heads/nested/refs/heads/topic']);

  expect(readLease(checkout)).toBe('');
});
