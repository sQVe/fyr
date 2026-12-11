import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { gitEnvironment, runGitIn } from './rebaseRepository.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const skillPath = fileURLToPath(new URL('../skills/pr/SKILL.md', import.meta.url));

const leaseCommandPatterns = [/`(git ls-remote [^`]+)`/u, /`(awk -v [^`]+)`/u];

// The commands that the pr skill gives for the remote head, which `fyr pr publish` takes as the lease
// of its push, joined so that the second runs only after the first succeeds.
const readLeaseCommand = (): string => {
  const skill = readFileSync(skillPath, 'utf8');
  const commands = leaseCommandPatterns.map((pattern) => pattern.exec(skill)?.[1] ?? '');

  return commands.join(' && ').replaceAll(/\s+/gu, ' ');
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

// Runs the commands for a branch of a remote, quoted for the shell as the skill says.
const runLeaseCommand = (checkout: string, remote: string, branch: string) => {
  const quotedBranch = branch.replaceAll("'", String.raw`'\''`);
  const headsFile = join(makeTemporaryFolder('fyr-lease-heads-'), 'heads');

  const command = readLeaseCommand()
    .replaceAll('<remote>', remote)
    .replaceAll('<branch>', () => quotedBranch)
    .replaceAll('<heads-file>', headsFile);

  return spawnSync('sh', ['-c', command], { cwd: checkout, env: gitEnvironment, encoding: 'utf8' });
};

// What the commands print for a branch of `origin`.
const readLease = (checkout: string, branch = 'topic'): string => {
  const { status, stderr, stdout } = runLeaseCommand(checkout, 'origin', branch);

  if (status !== 0) {
    throw new Error(stderr);
  }

  return stdout;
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

test.each(['feat/$HOME', 'topic"one', "it's"])(
  'the pr skill reads the remote head of the branch %s',
  (branch) => {
    const { checkout, git, pushed } = makeCheckout();

    git(['push', '--quiet', pushed, `HEAD:refs/heads/${branch}`]);

    const head = git(['rev-parse', 'HEAD']).trim();

    expect(readLease(checkout, branch)).toBe(`${head}\n`);
  },
);

test('the pr skill stops when the remote head cannot be read', () => {
  const { checkout } = makeCheckout();

  const result = runLeaseCommand(checkout, 'missing', 'topic');

  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe('');
});
