import { Effect, Layer } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { TestConsole } from 'effect/testing';
import { describe, expect, test } from 'vitest';

import {
  refuseGh,
  refusingEffects,
  runCliTest as run,
  unusedPaths,
  usage,
  withCliServices,
} from '../../../tests/cliHarness.ts';
import { withGh } from '../../../tests/ghService.ts';
import {
  baseTarget,
  connection,
  head,
  makeBranchResponse,
  makePullRequestResponse,
  upToDateRule,
} from '../../../tests/pullRequestResponse.ts';
import { GhCommandError } from '../../core/pr/gh/gh.ts';
import { runCli } from '../cli.ts';

describe('fyr pr status', () => {
  test('prints the status of the pull request and exits 0 when it is ready', () => {
    const ghCalls: string[][] = [];

    const result = run(['pr', 'status', '30'], unusedPaths, (ghArguments) => {
      ghCalls.push(ghArguments);

      return makePullRequestResponse();
    });

    expect(result).toEqual({
      exitCode: 0,
      stdout: [
        `Head: ${head}`,
        'Draft: no',
        'Checks: required',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
        '',
      ].join('\n'),
      stderr: '',
    });

    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual(['number=30']);
  });

  test.each(['2147483648', '99999999999999999999'])(
    "rejects '%s' as above the largest pull request number without running gh",
    (argument) => {
      const result = run(['pr', 'status', argument]);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: '${argument}' is above the largest pull request number, 2147483647\n${usage}`,
      });
    },
  );

  test('accepts the largest number GraphQL can hold', () => {
    const ghCalls: string[][] = [];

    run(['pr', 'status', '2147483647'], unusedPaths, (ghArguments) => {
      ghCalls.push(ghArguments);

      return makePullRequestResponse();
    });

    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual(['number=2147483647']);
  });

  test('prints the status and exits 1 when the pull request is not ready', () => {
    const baseRef = {
      target: baseTarget,
      branchProtectionRule: null,
      rules: connection([upToDateRule]),
    };

    const result = run(['pr', 'status', '30'], unusedPaths, () =>
      makePullRequestResponse({ mergeStateStatus: 'BEHIND', baseRef }),
    );

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 1,
      stderr: '',
    });

    expect(result.stdout).toMatch(
      /\nMerge state: BEHIND\nMergeable: MERGEABLE\nReady: not ready: merge state is BEHIND\n$/u,
    );
  });

  test('reports a gh failure with its message and exits 2', () => {
    const result = run(['pr', 'status', '9999'], unusedPaths, () => {
      throw new GhCommandError({
        message: 'gh: Could not resolve to a PullRequest with the number of 9999.',
        exitStatus: 1,
      });
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: gh: Could not resolve to a PullRequest with the number of 9999.\n',
    });
  });

  test('exits 2 for a merged pull request whose base branch is gone', () => {
    const result = run(['pr', 'status', '30'], unusedPaths, () =>
      makePullRequestResponse({ state: 'MERGED', baseRef: null }),
    );

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: the base branch no longer exists, so its required checks are ' +
        'unknown\n',
    });
  });

  test('reports a response it cannot read and exits 2', () => {
    const result = run(['pr', 'status', '30'], unusedPaths, () => 'Not Found');

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'fyr: pr status stopped: gh returned output that is not JSON\n',
    });
  });

  test.each(['abc', '0', '-1', '1.5', '30abc', '#30', ''])(
    "rejects '%s' as a pull request number without running gh",
    (argument) => {
      const result = run(['pr', 'status', argument]);

      expect(result).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: '${argument}' is not a pull request number\n${usage}`,
      });
    },
  );

  test('reads the pull request of the current branch when no number is given', () => {
    const ghCalls: string[][] = [];

    const result = run(['pr', 'status'], unusedPaths, (ghArguments) => {
      ghCalls.push(ghArguments);

      return ghCalls.length === 1 ? makeBranchResponse([31]) : makePullRequestResponse();
    });

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: '',
    });

    expect(result.stdout).toMatch(/\nReady: ready\n$/u);
    expect(ghCalls.map((ghArguments) => ghArguments[7])).toEqual(['branch={branch}', 'number=31']);
  });

  test('exits 2 when the current branch has no open pull request', () => {
    const result = run(['pr', 'status'], unusedPaths, () => makeBranchResponse([]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: no open pull request from this repository has the current ' +
        'branch as its head; pass a pull request number\n',
    });
  });

  test('exits 2 when several open pull requests have the current branch as their head', () => {
    const result = run(['pr', 'status'], unusedPaths, () => makeBranchResponse([12, 15]));

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: the open pull requests #12 and #15 both have the current ' +
        'branch as their head; pass a pull request number\n',
    });
  });

  test('rejects a second argument', () => {
    const result = run(['pr', 'status', '30', '31']);

    expect(result).toEqual({
      exitCode: 2,
      stdout: '',
      stderr: `fyr: unexpected argument '31' for pr status\n${usage}`,
    });
  });
});

describe('runPrStatusCommand', () => {
  test('reports an extra argument on the console, not through the command output', () => {
    const outputWrites: string[] = [];

    const output = {
      stdout: (text: string) => {
        outputWrites.push(text);
      },
      stderr: (text: string) => {
        outputWrites.push(text);
      },
    };

    const program = Effect.gen(function* () {
      const exitCode = yield* runCli(
        ['pr', 'status', '30', '31'],
        output,
        unusedPaths,
        refusingEffects,
      );

      const errorLines = yield* TestConsole.errorLines;

      return { exitCode, errorLines };
    });

    const result = Effect.runSync(
      program.pipe(
        withGh(refuseGh),
        withCliServices,
        Effect.provide(Layer.merge(TestConsole.layer, SecureRandom.layerWebCrypto)),
      ),
    );

    expect({ ...result, outputWrites }).toEqual({
      exitCode: 2,
      errorLines: [`fyr: unexpected argument '31' for pr status\n${usage.slice(0, -1)}`],
      outputWrites: [],
    });
  });
});
