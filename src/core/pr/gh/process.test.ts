import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { makeGhExecutable } from '../../../../tests/ghExecutable.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import { Gh, GhCommandError, GhExitError, isRefusedByGitHub, runGhProcess } from './process.ts';

describe('GhExitError', () => {
  test('carries its own name, the message and the exit status of gh', () => {
    const failure = new GhExitError('gh: Not Found (HTTP 404)', 1);

    expect(String(failure)).toBe('GhExitError: gh: Not Found (HTTP 404)');
    expect(failure.exitStatus).toBe(1);
  });
});

describe('isRefusedByGitHub', () => {
  test.each([
    ['a REST refusal', new GhExitError('gh: Validation Failed (HTTP 422)', 1), true],
    ['a server error', new GhExitError('gh: Bad Gateway (HTTP 502)', 1), false],
    ['a connection reset', new GhExitError('read: connection reset by peer', 1), false],
    ['an error from another source', new Error('Bad Request (HTTP 400)'), false],
  ] as const)('reports whether %s is a refusal', (_name, error, expected) => {
    expect(isRefusedByGitHub(error)).toBe(expected);
  });
});

describe('runGhProcess', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('runs gh with each argument as given and returns what it prints', () => {
    vi.stubEnv('PATH', makeGhExecutable(String.raw`printf '<%s>\n' "$@"`));

    const output = runGhProcess(['api', 'query=a b; echo $HOME', '{owner}']);

    expect(output).toBe('<api>\n<query=a b; echo $HOME>\n<{owner}>\n');
  });

  test('returns output larger than the default buffer of a child process', () => {
    vi.stubEnv(
      'PATH',
      makeGhExecutable('/usr/bin/head -c 2000000 /dev/zero | /usr/bin/tr "\\0" "x"'),
    );

    expect(runGhProcess([])).toHaveLength(2_000_000);
  });

  test('throws with what gh wrote to stderr when gh fails', () => {
    vi.stubEnv(
      'PATH',
      makeGhExecutable('echo "partial"; echo "gh: Not Found (HTTP 404)" >&2; exit 1'),
    );

    expect(() => runGhProcess(['api'])).toThrow(new GhExitError('gh: Not Found (HTTP 404)', 1));
  });

  test('throws with the exit status when gh fails without writing to stderr', () => {
    vi.stubEnv('PATH', makeGhExecutable('exit 4'));

    expect(() => runGhProcess(['api'])).toThrow(new GhExitError('gh exited with status 4', 4));
  });

  test('throws with the spawn error when gh is not installed', () => {
    vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-gh-'));

    expect(() => runGhProcess(['api'])).toThrow(
      new Error('gh could not start: spawnSync gh ENOENT'),
    );
  });
});

describe('Gh', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect('runs gh with each argument as given and returns what it prints', () =>
    Effect.gen(function* () {
      vi.stubEnv('PATH', makeGhExecutable(String.raw`printf '<%s>\n' "$@"`));

      const gh = yield* Gh;
      const output = yield* gh.run(['api', '{owner}']);

      expect(output).toBe('<api>\n<{owner}>\n');
    }).pipe(Effect.provide(Gh.layer)),
  );

  it.effect('fails with what gh wrote to stderr and its exit status', () =>
    Effect.gen(function* () {
      vi.stubEnv('PATH', makeGhExecutable('echo "gh: Not Found (HTTP 404)" >&2; exit 1'));

      const gh = yield* Gh;
      const failure = yield* Effect.flip(gh.run(['api']));

      expect(failure).toEqual(
        new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
      );
    }).pipe(Effect.provide(Gh.layer)),
  );

  it.effect('fails with no exit status when gh is not installed', () =>
    Effect.gen(function* () {
      vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-gh-'));

      const gh = yield* Gh;
      const failure = yield* Effect.flip(gh.run(['api']));

      expect(failure).toEqual(
        new GhCommandError({
          message: 'gh could not start: spawnSync gh ENOENT',
          exitStatus: null,
        }),
      );
    }).pipe(Effect.provide(Gh.layer)),
  );
});
