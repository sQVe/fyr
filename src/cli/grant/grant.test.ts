import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { TestClock, TestConsole } from 'effect/testing';
import { afterEach, describe, expect, vi } from 'vitest';

import { refusingEffects, unusedPaths, usage } from '../../../tests/cliHarness.ts';
import { findGrantFile, grantToken, inGrantRepository } from '../../../tests/grantRepository.ts';
import type { GrantServices } from '../../../tests/grantRepository.ts';
import { failFileCall, failLockRemoval, withLockFiles } from '../../../tests/lockFiles.ts';
import type { ChangeFiles } from '../../../tests/lockFiles.ts';
import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { Git } from '../../core/git.ts';
import { runGhProcess } from '../../core/pr/gh/gh.ts';
import type { RunGh } from '../../core/pr/gh/gh.ts';
import { runCli } from '../cli.ts';

const startArguments = [
  'start',
  'full-stop',
  '--branch',
  'feat/grant',
  '--task',
  'Fix ME-2410',
  '--words',
  'Full stop: fix ME-2410',
  '--source',
  'owner',
];

const plannedRecord = [
  '{',
  '  "kind": "full-stop",',
  '  "branch": "feat/grant",',
  '  "repository": "sQVe/fyr",',
  '  "task": "Fix ME-2410",',
  '  "words": "Full stop: fix ME-2410",',
  '  "source": "owner"',
  '}',
].join('\n');

const joinLines = (lines: readonly unknown[]): string =>
  lines.map((line) => `${String(line)}\n`).join('');

const runGrantCommand = (grantArguments: string[]) =>
  runCli(['grant', ...grantArguments], unusedPaths, refusingEffects);

// Runs one `fyr grant` command and returns what it printed. Earlier commands of the same test
// printed to the same console, so only the lines of this one count.
const runGrant = (grantArguments: string[], changeFiles: ChangeFiles = (files) => files) =>
  Effect.gen(function* () {
    const logsBefore = (yield* TestConsole.logLines).length;
    const errorsBefore = (yield* TestConsole.errorLines).length;
    const exitCode = yield* runGrantCommand(grantArguments).pipe(withLockFiles(changeFiles));
    const logLines = yield* TestConsole.logLines;
    const errorLines = yield* TestConsole.errorLines;

    return {
      exitCode,
      stdout: joinLines(logLines.slice(logsBefore)),
      stderr: joinLines(errorLines.slice(errorsBefore)),
    };
  });

const findDigest = (stdout: string): string => {
  const digest = /^Digest: (?<digest>[0-9a-f]{64})$/mu.exec(stdout)?.groups?.digest;

  if (digest === undefined) {
    throw new Error(`no digest in:\n${stdout}`);
  }

  return digest;
};

const startForReal = Effect.gen(function* () {
  const dryRun = yield* runGrant([...startArguments, '--dry-run']);

  return yield* runGrant([...startArguments, '--sha256', findDigest(dryRun.stdout)]);
});

// Files whose removal of a lock fails, as when the disk goes away after the write.
const unreleasableFiles = failLockRemoval('disk gone');

// Files that cannot make a lock, as when the folder takes no new links.
const failingFiles: ChangeFiles = (files) => ({
  ...files,
  link: (existingPath) =>
    Effect.fail(failFileCall('link', existingPath, 'EACCES: permission denied')),
});

// Files that cannot put a written grant in place, as when the disk is full.
const unrenamableFiles: ChangeFiles = (files) => ({
  ...files,
  rename: (oldPath) =>
    Effect.fail(failFileCall('rename', oldPath, 'ENOSPC: no space left on device')),
});

const releaseProblem =
  'the lock of the grant of feat/grant stays until this process ends: disk gone';

const inRepository = <Value, Failure>(
  ceiling: string | undefined,
  effect: (folder: string) => Effect.Effect<Value, Failure, GrantServices>,
) => inGrantRepository(ceiling, effect).pipe(Effect.provide(TestConsole.layer));

// Runs the gh process on a path without gh, and keeps the path of git.
const runGhWithoutGh: RunGh = (ghArguments) => {
  vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-gh-'));

  try {
    return runGhProcess(ghArguments);
  } finally {
    vi.unstubAllEnvs();
  }
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('fyr grant start', () => {
  it.effect('prints the record a dry run would write and its digest, and writes nothing', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const result = yield* runGrant([...startArguments, '--dry-run']);
        const fileSystem = yield* FileSystem.FileSystem;
        const digest = findDigest(result.stdout);

        expect(result).toEqual({
          exitCode: 0,
          stdout: `${plannedRecord}\nDigest: ${digest}\nResult: dry-run\n`,
          stderr: '',
        });

        expect(yield* fileSystem.exists(findGrantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('writes the grant with the digest of the dry run and prints its token', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const result = yield* startForReal;
        const fileSystem = yield* FileSystem.FileSystem;

        expect(result).toEqual({
          exitCode: 0,
          stdout: [
            'Started: 2026-12-08T10:00:00.000Z',
            'Expires: 2026-12-08T11:30:00.000Z',
            `Token: ${grantToken}`,
            'Result: started',
            '',
          ].join('\n'),
          stderr: '',
        });

        expect(yield* fileSystem.exists(findGrantFile(folder, 'feat/grant'))).toBe(true);
      }),
    ),
  );

  it.effect('prints each refusal of a dry run and exits 1 with the tag of the first', () =>
    inRepository(undefined, () =>
      Effect.gen(function* () {
        const branchArguments = startArguments.map((argument) =>
          argument === 'feat/grant' ? 'main' : argument,
        );

        const result = yield* runGrant([...branchArguments, '--dry-run']);

        expect(result.exitCode).toBe(1);

        expect(result.stdout).toMatch(
          new RegExp(
            [
              String.raw`\nDigest: [0-9a-f]{64}`,
              'Refused: this clone allows no grant; .*',
              'Refused: main is the default branch of sQVe/fyr; a grant covers a task branch',
              'Result: above-ceiling\n$',
            ].join('\n'),
            'u',
          ),
        );
      }),
    ),
  );

  it.effect('refuses full-send from a schedule and exits 1', () =>
    inRepository('full-send', () =>
      Effect.gen(function* () {
        const scheduledArguments = startArguments.map((argument) => {
          if (argument === 'full-stop') {
            return 'full-send';
          }

          return argument === 'owner' ? 'schedule' : argument;
        });

        const result = yield* runGrant([...scheduledArguments, '--dry-run']);

        expect(result.exitCode).toBe(1);

        expect(result.stdout).toContain(
          'Refused: a schedule never grants full-send; it may grant full-stop\n' +
            'Result: scheduled-full-send\n',
        );
      }),
    ),
  );

  it.effect('prints the token and exits 0 when the lock stays after the write', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const dryRun = yield* runGrant([...startArguments, '--dry-run']);
        const digestArguments = ['--sha256', findDigest(dryRun.stdout)];
        const result = yield* runGrant([...startArguments, ...digestArguments], unreleasableFiles);

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(`Token: ${grantToken}\nResult: started\n`);
        expect(result.stderr).toBe(`fyr: grant start: ${releaseProblem}\n`);
      }),
    ),
  );

  it.effect('refuses a second grant on the branch and exits 1', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        const result = yield* runGrant([
          ...startArguments,
          '--sha256',
          findDigest((yield* runGrant([...startArguments, '--dry-run'])).stdout),
        ]);

        expect(result).toEqual({
          exitCode: 1,
          stdout: [
            'Refused: feat/grant has an active full-stop grant from 2026-12-08T10:00:00.000Z ' +
              'until 2026-12-08T11:30:00.000Z',
            'Result: grant-active',
            '',
          ].join('\n'),
          stderr: '',
        });
      }),
    ),
  );

  it.effect('exits 2 when the digest is not the one of the planned record', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const result = yield* runGrant([...startArguments, '--sha256', '0'.repeat(64)]);
        const fileSystem = yield* FileSystem.FileSystem;

        const dryRun = yield* runGrant([...startArguments, '--dry-run']);
        const digest = findDigest(dryRun.stdout);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr:
            `fyr: grant start stopped: the planned grant has the digest ${digest}, and the ` +
            `given digest is ${'0'.repeat(64)}; run --dry-run again\n`,
        });

        expect(yield* fileSystem.exists(findGrantFile(folder, 'feat/grant'))).toBe(false);
      }),
    ),
  );

  it.effect('exits 2 with the message of a failure it does not expect', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const brokenGit = { run: () => Effect.die(new Error('git broke')) };

        const exitCode = yield* runGrantCommand(['show']).pipe(
          Effect.provideService(Git, brokenGit),
        );

        const errorLines = yield* TestConsole.errorLines;

        expect({ exitCode, errorLines }).toEqual({
          exitCode: 2,
          errorLines: ['fyr: grant show stopped: git broke'],
        });
      }),
    ),
  );

  it.effect('exits 2 with the message of the system when the lock cannot be made', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const dryRun = yield* runGrant([...startArguments, '--dry-run']);

        const exitCode = yield* runGrantCommand([
          ...startArguments,
          '--sha256',
          findDigest(dryRun.stdout),
        ]).pipe(withLockFiles(failingFiles));

        const errorLines = yield* TestConsole.errorLines;

        expect({ exitCode, errorLines }).toEqual({
          exitCode: 2,
          errorLines: ['fyr: grant start stopped: EACCES: permission denied'],
        });
      }),
    ),
  );

  it.effect('exits 2 with the message of the system when the grant cannot be written', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const dryRun = yield* runGrant([...startArguments, '--dry-run']);

        const exitCode = yield* runGrantCommand([
          ...startArguments,
          '--sha256',
          findDigest(dryRun.stdout),
        ]).pipe(withLockFiles(unrenamableFiles));

        const errorLines = yield* TestConsole.errorLines;

        expect({ exitCode, errorLines }).toEqual({
          exitCode: 2,
          errorLines: ['fyr: grant start stopped: ENOSPC: no space left on device'],
        });
      }),
    ),
  );

  it.effect('exits 2 with the message of gh when gh fails', () =>
    inGrantRepository(
      'full-stop',
      () =>
        Effect.gen(function* () {
          const result = yield* runGrant([...startArguments, '--dry-run']);

          expect(result).toEqual({
            exitCode: 2,
            stdout: '',
            stderr: 'fyr: grant start stopped: gh: not logged in\n',
          });
        }),
      () => {
        throw new Error('gh: not logged in');
      },
    ).pipe(Effect.provide(TestConsole.layer)),
  );

  it.effect('exits 2 on a branch name that git refuses', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const branchArguments = startArguments.map((argument) =>
          argument === 'feat/grant' ? 'two words' : argument,
        );

        const result = yield* runGrant([...branchArguments, '--dry-run']);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: "fyr: grant start stopped: 'two words' is not a valid branch name\n",
        });
      }),
    ),
  );

  // `@{-1}` names the branch checked out before, here master, once the reflog of HEAD records a
  // checkout.
  it.effect('exits 2 on a branch name that git expands to another branch', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const git = yield* Git;
        const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

        const identity = {
          GIT_AUTHOR_NAME: 'fyr',
          GIT_AUTHOR_EMAIL: 'fyr@example.com',
          GIT_COMMITTER_NAME: 'fyr',
          GIT_COMMITTER_EMAIL: 'fyr@example.com',
        };

        const output = yield* git.run(['commit-tree', emptyTree, '-m', 'start'], identity);
        const commit = output.trim();

        yield* git.run(['update-ref', 'refs/heads/master', commit]);
        yield* git.run(['update-ref', 'refs/heads/feat/other', commit]);

        yield* git.run([
          'symbolic-ref',
          '-m',
          'checkout: moving from master to feat/other',
          'HEAD',
          'refs/heads/feat/other',
        ]);

        const branchArguments = startArguments.map((argument) =>
          argument === 'feat/grant' ? '@{-1}' : argument,
        );

        const expanded = yield* git.run(['check-ref-format', '--branch', '@{-1}']);
        const result = yield* runGrant([...branchArguments, '--dry-run']);

        expect(expanded).toBe('master\n');

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: "fyr: grant start stopped: '@{-1}' is not a valid branch name\n",
        });
      }),
    ),
  );

  it.effect('exits 4 and names gh when gh is not installed', () =>
    inGrantRepository(
      'full-stop',
      () =>
        Effect.gen(function* () {
          const result = yield* runGrant([...startArguments, '--dry-run']);

          expect(result).toEqual({
            exitCode: 4,
            stdout: '',
            stderr: 'fyr: grant start stopped: gh could not start: spawnSync gh ENOENT\n',
          });
        }),
      runGhWithoutGh,
    ).pipe(Effect.provide(TestConsole.layer)),
  );

  const withoutOption = (option: string): string[] => {
    const index = startArguments.indexOf(option);

    return [...startArguments.slice(0, index), ...startArguments.slice(index + 2), '--dry-run'];
  };

  it.effect.each<[string[], string]>([
    [withoutOption('--branch'), 'grant start needs --branch <branch>'],
    [withoutOption('--task'), 'grant start needs --task <text>'],
    [withoutOption('--words'), 'grant start needs --words <text>, the words of the owner'],
    [withoutOption('--source'), 'grant start needs --source <owner|schedule>'],
    [
      [
        ...startArguments.map((argument) => (argument === 'Fix ME-2410' ? ' ' : argument)),
        '--dry-run',
      ],
      'grant start needs --task <text>',
    ],
    [
      ['start', 'full-pause', ...startArguments.slice(2), '--dry-run'],
      "'full-pause' is not a grant kind; use full-stop or full-send",
    ],
    [
      [
        ...startArguments.map((argument) => (argument === 'owner' ? 'agent' : argument)),
        '--dry-run',
      ],
      "'agent' is not a grant source; use owner or schedule",
    ],
    [startArguments, 'grant start needs --dry-run or --sha256 <digest>'],
    [
      [...startArguments, '--dry-run', '--sha256', '0'.repeat(64)],
      'grant start takes --dry-run or --sha256, not both',
    ],
    [
      [...startArguments, '--sha256', 'abc'],
      "'abc' is not a SHA-256 digest of 64 lowercase hex digits",
    ],
    [[...startArguments, '--branch', 'feat/other', '--dry-run'], '--branch was given twice'],
    [[...startArguments, '--dry-run', '--token', 'x'], "unknown option '--token' for grant start"],
    [[...startArguments, '--dry-run', 'extra'], "unexpected argument 'extra' for grant start"],
    [['start', 'full-stop', '--branch', '--task', 'x'], '--branch needs a value'],
    [['start', '--dry-run'], 'grant start needs a kind: full-stop or full-send'],
  ])('exits 2 for bad input: %j', ([grantArguments, problem]) =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const result = yield* runGrant(grantArguments);

        expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
      }),
    ),
  );
});

describe('fyr grant show', () => {
  it.effect('prints one line per active grant', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        const result = yield* runGrant(['show']);

        expect(result).toEqual({
          exitCode: 0,
          stdout: [
            'Grant: full-stop feat/grant repository=sQVe/fyr source=owner ' +
              'started=2026-12-08T10:00:00.000Z expires=2026-12-08T11:30:00.000Z',
            'Result: active',
            '',
          ].join('\n'),
          stderr: '',
        });
      }),
    ),
  );

  it.effect('prints the grants as one JSON document without their tokens', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        const result = yield* runGrant(['show', '--branch', 'feat/grant', '--json']);

        expect(result.exitCode).toBe(0);

        expect(JSON.parse(result.stdout)).toEqual({
          grants: [
            {
              kind: 'full-stop',
              branch: 'feat/grant',
              repository: 'sQVe/fyr',
              task: 'Fix ME-2410',
              words: 'Full stop: fix ME-2410',
              source: 'owner',
              startedAt: '2026-12-08T10:00:00.000Z',
              expiresAt: '2026-12-08T11:30:00.000Z',
            },
          ],
          result: 'active',
        });
      }),
    ),
  );

  it.effect('prints only the grant of --branch', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        expect(yield* runGrant(['show', '--branch', 'feat/other'])).toEqual({
          exitCode: 0,
          stdout: 'Grants: none\nResult: none\n',
          stderr: '',
        });
      }),
    ),
  );

  it.effect('exits 2 with the problem when a record cannot be read', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = findGrantFile(folder, 'feat/grant');

        yield* fileSystem.makeDirectory(join(file, '..'), { recursive: true });
        yield* fileSystem.writeFileString(file, '{}');

        const result = yield* runGrant(['show']);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: expect.stringMatching(
            new RegExp(`^fyr: grant show stopped: the grant ${file} is unreadable: `, 'u'),
          ) as unknown,
        });
      }),
    ),
  );

  it.effect('prints the problem as JSON with --json when a record cannot be read', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = findGrantFile(folder, 'feat/grant');

        yield* fileSystem.makeDirectory(join(file, '..'), { recursive: true });
        yield* fileSystem.writeFileString(file, '{}');

        const result = yield* runGrant(['show', '--json']);
        const problem = result.stderr.replace('fyr: grant show stopped: ', '').trimEnd();

        expect(result.exitCode).toBe(2);
        expect(problem).toContain(`the grant ${file} is unreadable: `);
        expect(JSON.parse(result.stdout)).toEqual({ problem, result: 'unreadable' });
      }),
    ),
  );

  it.effect('prints the problem as JSON with --json when a directory stands at the record', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = findGrantFile(folder, 'feat/grant');

        yield* fileSystem.makeDirectory(file, { recursive: true });

        const result = yield* runGrant(['show', '--json']);
        const problem = result.stderr.replace('fyr: grant show stopped: ', '').trimEnd();

        expect(result.exitCode).toBe(2);
        expect(problem).toContain(`the grant ${file} is unreadable: `);
        expect(JSON.parse(result.stdout)).toEqual({ problem, result: 'unreadable' });
      }),
    ),
  );

  it.effect('prints the problem as JSON with --json when a file stands at the grant folder', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const grants = join(folder, '.git', 'fyr', 'grants');

        yield* fileSystem.makeDirectory(join(grants, '..'), { recursive: true });
        yield* fileSystem.writeFileString(grants, '');

        const result = yield* runGrant(['show', '--json']);
        const problem = result.stderr.replace('fyr: grant show stopped: ', '').trimEnd();

        expect(result.exitCode).toBe(2);
        expect(problem).toContain(`the grant folder ${grants} is unreadable: `);
        expect(JSON.parse(result.stdout)).toEqual({ problem, result: 'unreadable' });
      }),
    ),
  );

  it.effect("names the system's problem when a directory stands at the record", () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = findGrantFile(folder, 'feat/grant');

        yield* fileSystem.makeDirectory(file, { recursive: true });

        const result = yield* runGrant(['show']);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: `fyr: grant show stopped: the grant ${file} is unreadable: EISDIR: illegal operation on a directory, read\n`,
        });
      }),
    ),
  );

  it.effect("names the system's problem when a file stands at the grant folder", () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const grants = join(folder, '.git', 'fyr', 'grants');

        yield* fileSystem.makeDirectory(join(grants, '..'), { recursive: true });
        yield* fileSystem.writeFileString(grants, '');

        const result = yield* runGrant(['show']);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: `fyr: grant show stopped: the grant folder ${grants} is unreadable: ENOTDIR: not a directory, scandir '${grants}'\n`,
        });
      }),
    ),
  );

  it.effect('exits 2 on a start time that names no real instant', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = findGrantFile(folder, 'feat/grant');

        yield* startForReal;

        const text = yield* fileSystem.readFileString(file);

        yield* fileSystem.writeFileString(file, text.replace('2026-12-08T10', '2026-02-30T10'));

        const result = yield* runGrant(['show']);

        expect(result.exitCode).toBe(2);
        expect(result.stderr).toContain("'2026-02-30T10:00:00.000Z' is not a real instant");
      }),
    ),
  );

  it.effect('exits 4 and names git when git is not installed', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-git-'));

        const result = yield* runGrant(['show']);

        expect(result).toEqual({
          exitCode: 4,
          stdout: '',
          stderr: 'fyr: grant show stopped: git could not start: spawnSync git ENOENT\n',
        });
      }),
    ),
  );

  it.effect('prints none once the grant expired', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;
        yield* TestClock.adjust('90 minutes');

        expect(yield* runGrant(['show', '--branch', 'feat/grant'])).toEqual({
          exitCode: 0,
          stdout: 'Grants: none\nResult: none\n',
          stderr: '',
        });

        expect(JSON.parse((yield* runGrant(['show', '--json'])).stdout)).toEqual({
          grants: [],
          result: 'none',
        });
      }),
    ),
  );

  it.effect.each<[string[], string]>([
    [['show', 'feat/grant'], "unexpected argument 'feat/grant' for grant show"],
    [['show', '--token', 'x'], "unknown option '--token' for grant show"],
    [['show', '--json', '--json'], '--json was given twice'],
    [['show', '--branch'], '--branch needs a value'],
  ])('exits 2 for bad input: %j', ([grantArguments, problem]) =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const result = yield* runGrant(grantArguments);

        expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
      }),
    ),
  );
});

describe('fyr grant end', () => {
  it.effect('removes the grant with its token', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        const result = yield* runGrant(['end', '--branch', 'feat/grant', '--token', grantToken]);

        expect(result).toEqual({ exitCode: 0, stdout: 'Result: ended\n', stderr: '' });
        expect((yield* runGrant(['show'])).stdout).toBe('Grants: none\nResult: none\n');
      }),
    ),
  );

  it.effect('exits 0 when the lock stays after the removal', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        const endArguments = ['end', '--branch', 'feat/grant', '--token', grantToken];
        const result = yield* runGrant(endArguments, unreleasableFiles);

        expect(result).toEqual({
          exitCode: 0,
          stdout: 'Result: ended\n',
          stderr: `fyr: grant end: ${releaseProblem}\n`,
        });
      }),
    ),
  );

  it.effect('refuses a wrong token, keeps the grant and exits 1', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        yield* startForReal;

        const result = yield* runGrant(['end', '--branch', 'feat/grant', '--token', 'x']);

        expect(result).toEqual({
          exitCode: 1,
          stdout:
            'Refused: the token does not match the grant of feat/grant\nResult: wrong-token\n',
          stderr: '',
        });

        expect((yield* runGrant(['show'])).stdout).toMatch(/\nResult: active\n$/u);
      }),
    ),
  );

  it.effect('exits 2 while another process holds the lock of the branch', () =>
    inRepository('full-stop', (folder) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const grants = join(folder, '.git', 'fyr', 'grants');
        const lockName = createHash('sha256').update('feat/grant').digest('hex');

        yield* startForReal;
        yield* fileSystem.writeFileString(join(grants, `${lockName}.lock`), String(process.pid));

        const result = yield* runGrant(['end', '--branch', 'feat/grant', '--token', grantToken]);

        expect(result).toEqual({
          exitCode: 2,
          stdout: '',
          stderr: `fyr: grant end stopped: process ${process.pid} holds the lock of the grant of feat/grant\n`,
        });
      }),
    ),
  );

  it.effect('exits 1 when the branch has no grant', () =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const result = yield* runGrant(['end', '--branch', 'feat/grant', '--token', grantToken]);

        expect(result).toEqual({
          exitCode: 1,
          stdout: 'Refused: feat/grant has no grant in this clone\nResult: no-grant\n',
          stderr: '',
        });
      }),
    ),
  );

  it.effect.each<[string[], string]>([
    [['end', '--token', 'x'], 'grant end needs --branch <branch>'],
    [['end', '--branch', 'feat/grant'], 'grant end needs --token <token>'],
    [
      ['end', '--branch', 'feat/grant', '--token', 'x', '--json'],
      "unknown option '--json' for grant end",
    ],
    [['end', 'feat/grant', '--token', 'x'], "unexpected argument 'feat/grant' for grant end"],
  ])('exits 2 for bad input: %j', ([grantArguments, problem]) =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const result = yield* runGrant(grantArguments);

        expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
      }),
    ),
  );
});

describe('fyr grant', () => {
  it.effect.each<[string[], string]>([
    [[], 'grant needs a command: start, show or end'],
    [['renew'], "unknown grant command 'renew'"],
  ])('exits 2 for bad input: %j', ([grantArguments, problem]) =>
    inRepository('full-stop', () =>
      Effect.gen(function* () {
        const result = yield* runGrant(grantArguments);

        expect(result).toEqual({ exitCode: 2, stdout: '', stderr: `fyr: ${problem}\n${usage}` });
      }),
    ),
  );
});
