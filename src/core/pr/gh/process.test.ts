import { spawnSync } from 'node:child_process';

import { it } from '@effect/vitest';
import { Effect, Exit } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { makeGhExecutable } from '../../../../tests/ghExecutable.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import {
  Gh,
  GhCommandError,
  hasGhExitStatus,
  httpStatusesOf,
  isRefusedByGitHub,
  runGhProcess,
  runGhWith,
} from './process.ts';

const catchThrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }

  return undefined;
};

describe('hasGhExitStatus', () => {
  test.each([
    [
      'gh exited with a status',
      new GhCommandError({ message: 'gh: Not Found', exitStatus: 1 }),
      true,
    ],
    [
      'gh did not run to the end',
      new GhCommandError({ message: 'killed', exitStatus: null }),
      false,
    ],
    ['an error from another source', new Error('gh: Not Found'), false],
  ] as const)('reports whether %s', (_name, error, expected) => {
    expect(hasGhExitStatus(error)).toBe(expected);
  });
});

describe('httpStatusesOf', () => {
  test.each([
    [
      'a refused request',
      new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
      [404],
    ],
    [
      'a message with two statuses',
      new GhCommandError({ message: 'gh: upstream (HTTP 502); missing (HTTP 404)', exitStatus: 1 }),
      [502, 404],
    ],
    [
      'a failure of gh with no HTTP status',
      new GhCommandError({ message: 'unknown command "stack"', exitStatus: 1 }),
      [],
    ],
    [
      'a gh that a signal ended after it printed a status',
      new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: null }),
      [404],
    ],
    ['an error from another source', new Error('gh: Not Found (HTTP 404)'), []],
  ] as const)('reads the HTTP statuses of %s', (_name, error, expected) => {
    expect(httpStatusesOf(error)).toEqual(expected);
  });
});

describe('isRefusedByGitHub', () => {
  test.each([
    [
      'a REST refusal',
      new GhCommandError({ message: 'gh: Validation Failed (HTTP 422)', exitStatus: 1 }),
      true,
    ],
    [
      'a server error',
      new GhCommandError({ message: 'gh: Bad Gateway (HTTP 502)', exitStatus: 1 }),
      false,
    ],
    [
      'a connection reset',
      new GhCommandError({ message: 'read: connection reset by peer', exitStatus: 1 }),
      false,
    ],
    [
      'a gh that a signal ended after it printed a refusal',
      new GhCommandError({ message: 'gh: Validation Failed (HTTP 422)', exitStatus: null }),
      true,
    ],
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
    vi.stubEnv('PATH', makeGhExecutable('head -c 2000000 /dev/zero | tr "\\0" "x"'));

    expect(runGhProcess([])).toHaveLength(2_000_000);
  });

  test('throws with what gh wrote to stderr when gh fails', () => {
    vi.stubEnv(
      'PATH',
      makeGhExecutable('echo "partial"; echo "gh: Not Found (HTTP 404)" >&2; exit 1'),
    );

    expect(catchThrown(() => runGhProcess(['api']))).toEqual(
      new GhCommandError({ message: 'gh: Not Found (HTTP 404)', exitStatus: 1 }),
    );
  });

  test('throws with the exit status when gh fails without writing to stderr', () => {
    vi.stubEnv('PATH', makeGhExecutable('exit 4'));

    expect(catchThrown(() => runGhProcess(['api']))).toEqual(
      new GhCommandError({ message: 'gh exited with status 4', exitStatus: 4 }),
    );
  });

  test('throws with no exit status when a signal ends gh', () => {
    vi.stubEnv('PATH', makeGhExecutable('kill -9 $$'));

    const thrown = catchThrown(() => runGhProcess(['api']));
    const exitStatus = thrown instanceof GhCommandError ? thrown.exitStatus : 'not a gh failure';

    expect(exitStatus).toBeNull();
  });

  test('names the signal that ended gh when gh prints nothing', () => {
    vi.stubEnv('PATH', makeGhExecutable('kill -TERM $$'));

    expect(catchThrown(() => runGhProcess(['api']))).toEqual(
      new GhCommandError({ message: 'gh was ended by signal SIGTERM', exitStatus: null }),
    );
  });

  test('throws with the spawn error when gh is not installed', () => {
    vi.stubEnv('PATH', makeTemporaryFolder('fyr-no-gh-'));

    expect(catchThrown(() => runGhProcess(['api']))).toEqual(
      new GhCommandError({
        message: 'gh could not start: spawnSync gh ENOENT',
        exitStatus: null,
        isToolMissing: true,
      }),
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
        new GhCommandError({
          message: 'gh: Not Found (HTTP 404)',
          exitStatus: 1,
        }),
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
          isToolMissing: true,
        }),
      );
    }).pipe(Effect.provide(Gh.layer)),
  );

  test('fails with GhCommandError when Node denies starting gh', () => {
    const reportFailure = [
      'const { Effect } = await import(process.argv[1]);',
      'const { Gh } = await import(process.argv[2]);',
      'const run = Effect.flatMap(Gh, (gh) => gh.run(["--version"]));',
      'const failure = await Effect.runPromise(Effect.flip(run).pipe(Effect.provide(Gh.layer)));',
      'process.stdout.write(failure._tag);',
    ].join('\n');

    const effectModule = import.meta.resolve('effect');
    const ghModule = import.meta.resolve('./process.ts');

    const nodeArguments = [
      '--permission',
      '--allow-fs-read=*',
      '--input-type=module',
      '--eval',
      reportFailure,
      effectModule,
      ghModule,
    ];

    const result = spawnSync(process.execPath, nodeArguments, {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
    });

    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: 'GhCommandError',
    });
  });
});

describe('runGhWith', () => {
  it.effect('passes on a gh failure in the error channel', () =>
    Effect.gen(function* () {
      const failure = new GhCommandError({ message: 'gh: Not Found', exitStatus: 1 });

      const running = runGhWith(() => {
        throw failure;
      })(['api']);

      const result = yield* Effect.flip(running);

      expect(result).toBe(failure);
    }),
  );

  it.effect('dies on a throw that is no gh failure', () =>
    Effect.gen(function* () {
      const bug = new TypeError('cannot read properties of undefined');

      const running = runGhWith(() => {
        throw bug;
      })(['api']);

      const exit = yield* Effect.exit(running);

      expect(exit).toEqual(Exit.die(bug));
    }),
  );
});
