import { it } from '@effect/vitest';
import { Effect, FileSystem } from 'effect';
import { TestClock, TestConsole } from 'effect/testing';
import { describe, expect } from 'vitest';

import { usage } from '../../../tests/cliHarness.ts';
import { findGrantFile, grantToken, inGrantRepository } from '../../../tests/grantRepository.ts';
import type { GrantServices } from '../../../tests/grantRepository.ts';
import { storeFiles } from '../../../tests/storeFiles.ts';
import { runGrantCommand } from './grant.ts';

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

// Runs one `fyr grant` command and returns what it printed. Earlier commands of the same test
// printed to the same console, so only the lines of this one count.
const runGrant = (grantArguments: string[]) =>
  Effect.gen(function* () {
    const logsBefore = (yield* TestConsole.logLines).length;
    const errorsBefore = (yield* TestConsole.errorLines).length;
    const exitCode = yield* runGrantCommand(grantArguments, storeFiles, usage);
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

const inRepository = <Value, Failure>(
  ceiling: string | undefined,
  effect: (folder: string) => Effect.Effect<Value, Failure, GrantServices>,
) => inGrantRepository(ceiling, effect).pipe(Effect.provide(TestConsole.layer));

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
