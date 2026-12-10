import { it } from '@effect/vitest';
import { Console, Effect } from 'effect';
import { TestConsole } from 'effect/testing';
import { describe, expect } from 'vitest';

import { runCliEffect, unusedPaths, usage, withCliServices } from '../../../tests/cliHarness.ts';
import { makePullRequestResponse } from '../../../tests/pullRequestResponse.ts';
import { commitAt } from '../../../tests/reviewRepository.ts';
import type { MergeResult } from '../../core/pr/merge/merge.ts';
import { parseCommand } from '../options.ts';
import { catchStops } from '../output.ts';
import { prMergeCommand, reportResult, toMergeRequest } from './merge.ts';

const head = commitAt(5);

const mergeCommit = 'c'.repeat(40);

const token = 'ab'.repeat(16);

const runMergeCommand = (mergeArguments: string[], answerGh: (call: string) => string) => {
  const ghCalls: string[][] = [];

  const runGh = (ghArguments: string[]): string => {
    ghCalls.push(ghArguments);

    return answerGh(ghArguments.join(' '));
  };

  const command = runCliEffect(['pr', 'merge', ...mergeArguments], unusedPaths, { runGh });

  return withCliServices(command).pipe(Effect.map((result) => ({ ...result, ghCalls })));
};

const parseMergeRequest = (mergeArguments: string[]) => {
  const parsed = parseCommand(prMergeCommand.spec, mergeArguments);

  if ('problem' in parsed) {
    throw new Error(parsed.problem);
  }

  return toMergeRequest(parsed);
};

const repositoryResponse = JSON.stringify({
  data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } } },
});

// The command reads the repository first, and then the status of the pull request.
const answerStatus = (changes: Record<string, unknown>) => (call: string) =>
  call.includes('statusCheckRollup') ? makePullRequestResponse(changes) : repositoryResponse;

const refuseCall = (): never => {
  throw new Error('this command must not run gh');
};

describe('fyr pr merge arguments', () => {
  it.effect.each([
    { mergeArguments: ['--token', token], problem: 'pr merge needs a pull request number' },
    { mergeArguments: ['30'], problem: 'pr merge needs --token <token>' },
    { mergeArguments: ['30', '--token'], problem: '--token needs a value' },
    { mergeArguments: ['30', '--token', ''], problem: '--token needs a value' },
    {
      mergeArguments: ['thirty', '--token', token],
      problem: "'thirty' is not a pull request number",
    },
    {
      mergeArguments: ['30', '31', '--token', token],
      problem: "unexpected argument '31' for pr merge",
    },
    {
      mergeArguments: ['30', '--token', token, '--admin'],
      problem: "unknown option '--admin' for pr merge",
    },
  ])('rejects $mergeArguments without running gh', ({ mergeArguments, problem }) =>
    Effect.gen(function* () {
      const result = yield* runMergeCommand(mergeArguments, refuseCall);

      expect(result).toMatchObject({
        exitCode: 2,
        stdout: '',
        stderr: `fyr: ${problem}\n${usage}`,
        ghCalls: [],
      });
    }),
  );

  it.effect('hands the pull request number and the token to the merge', () =>
    Effect.sync(() => {
      expect(parseMergeRequest(['--token', token, '30'])).toEqual({
        number: 30,
        token,
      });
    }),
  );
});

const mergeResults: readonly { result: MergeResult; exitCode: number; lines: string[] }[] = [
  {
    result: { outcome: 'merged', commit: mergeCommit },
    exitCode: 0,
    lines: [`Merge: ${mergeCommit}`],
  },
  {
    result: { outcome: 'refused', tag: 'stacked', message: 'the base\nis a branch' },
    exitCode: 1,
    lines: ['Refused: the base is a branch', 'Result: stacked'],
  },
  { result: { outcome: 'merge-queued' }, exitCode: 1, lines: ['Result: merge-queued'] },
  { result: { outcome: 'head-changed' }, exitCode: 1, lines: ['Result: head-changed'] },
  {
    result: { outcome: 'unknown', message: 'HTTP 502\nBad gateway' },
    exitCode: 5,
    lines: [
      'Unknown: the outcome of the merge is unknown: HTTP 502 Bad gateway',
      'Result: unknown',
    ],
  },
];

describe('fyr pr merge output', () => {
  it.effect.each(mergeResults)(
    'prints a $result.outcome result and exits $exitCode',
    ({ result, exitCode, lines }) =>
      Effect.gen(function* () {
        const reported = yield* reportResult(result);
        const printed = yield* TestConsole.logLines;

        expect(reported).toBe(exitCode);
        expect(printed).toEqual(lines);
      }).pipe(Effect.provide(TestConsole.layer)),
  );

  const closedPipe: Console.Console = {
    ...globalThis.console,
    log: () => {
      throw new Error('EPIPE: broken pipe, write');
    },
    error: () => {},
  };

  it.effect.each(
    mergeResults.map(({ result }) => ({
      result,
      exitCode: result.outcome === 'refused' ? 2 : 5,
    })),
  )('exits $exitCode when printing the $result.outcome result fails', ({ result, exitCode }) =>
    Effect.gen(function* () {
      const reported = yield* reportResult(result).pipe(catchStops('pr merge'));

      expect(reported).toBe(exitCode);
    }).pipe(Effect.provideService(Console.Console, closedPipe)),
  );

  it.effect('reports the result of the merge that the command runs', () =>
    Effect.gen(function* () {
      const blocked = answerStatus({ headRefOid: head, mergeStateStatus: 'BLOCKED' });

      const result = yield* runMergeCommand(['30', '--token', token], blocked);
      const reason = `fyr pr status does not call ${head} ready: merge state is BLOCKED`;

      expect(result).toMatchObject({
        exitCode: 1,
        stdout: `Refused: ${reason}\nResult: not-ready\n`,
        stderr: '',
      });
    }),
  );

  it.effect('stops with exit 2 and merges nothing when a read of gh fails', () =>
    Effect.gen(function* () {
      const unheard = answerStatus({ state: 'UNHEARD_OF' });

      const result = yield* runMergeCommand(['30', '--token', token], unheard);

      expect(result).toMatchObject({
        exitCode: 2,
        stdout: '',
        stderr: "fyr: pr merge stopped: gh returned an unknown pull request state: 'UNHEARD_OF'\n",
      });

      expect(result.ghCalls).toHaveLength(2);
    }),
  );
});
