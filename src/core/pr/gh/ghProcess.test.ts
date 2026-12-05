import { afterEach, describe, expect, test, vi } from 'vitest';

import { makeGhExecutable } from '../../../../tests/ghExecutable.ts';
import { makeTemporaryFolder } from '../../../../tests/temporaryFolders.ts';
import { GhExitError, runGhProcess } from './ghProcess.ts';

describe('GhExitError', () => {
  test('carries its own name, the message and the exit status of gh', () => {
    const failure = new GhExitError('gh: Not Found (HTTP 404)', 1);

    expect(String(failure)).toBe('GhExitError: gh: Not Found (HTTP 404)');
    expect(failure.exitStatus).toBe(1);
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
