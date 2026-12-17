import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { TestConsole } from 'effect/testing';
import { describe, expect } from 'vitest';

import { inputError, PublishReleaseError } from '../../../core/publish/publish.ts';
import type {
  PreviewResult,
  Problem,
  PublishResult,
  ResultTag,
} from '../../../core/publish/publish.ts';
import { runDryRun, runPublish } from './run.ts';
import type { PublishOutput } from './run.ts';

type Stop = Extract<PublishResult<string>, { outcome: 'halted' }>['stop'];

const output: PublishOutput<string> = {
  command: 'fake publish',
  describePreview: ({ writes }) => `Write: ${writes.join(' ')}\n`,
  describeReports: ({ reports }) =>
    reports.map(({ write, outcome }) => `${write}: ${outcome}\n`).join(''),
  redact: (text) => text,
};

const driftProblem: Problem = { kind: 'drift', text: 'the target moved' };
const refusedProblem: Problem = { kind: 'refused', text: 'the rule forbids it' };

const stopped = (problem: Problem) => ({ outcome: 'stopped' as const, problems: [problem] });

const halted = (stop: Stop): PublishResult<string> => ({
  outcome: 'halted',
  reports: [{ write: 'first', outcome: 'not sent' }],
  reason: 'why',
  stop,
  url: undefined,
  notes: [],
});

const published: PublishResult<string> = {
  outcome: 'published',
  reports: [{ write: 'first', outcome: 'landed' }],
  url: undefined,
  notes: [],
};

const lines = (...entries: string[]): string => entries.map((entry) => `${entry}\n`).join('');

const capture = (run: Effect.Effect<number>) =>
  Effect.gen(function* () {
    const exitCode = yield* run;
    const logLines = yield* TestConsole.logLines;
    const errorLines = yield* TestConsole.errorLines;

    return {
      exitCode,
      stdout: lines(...logLines.map(String)),
      stderr: lines(...errorLines.map(String)),
    };
  }).pipe(Effect.provide(TestConsole.layer));

const wroteNothing = lines('fyr: pr fake publish wrote nothing');
const stoppedEarly = lines('fyr: pr fake publish stopped before it sent every write');
const stoppedOn = (message: string) => lines(`fyr: pr fake publish stopped: ${message}`);

describe('runDryRun', () => {
  const clear: PreviewResult<string> = {
    outcome: 'clear',
    url: 'https://example.test/pull/1',
    notes: [],
    writes: ['first'],
    digest: 'd'.repeat(64),
  };

  it.effect.each<[string, PreviewResult<string>, number, string, string]>([
    [
      'previewed',
      clear,
      0,
      lines('Dry run: wrote nothing.', 'Write: first', 'Result: previewed'),
      '',
    ],
    [
      'drift',
      stopped(driftProblem),
      1,
      lines('Drift: the target moved', 'Result: drift'),
      wroteNothing,
    ],
    [
      'refused',
      stopped(refusedProblem),
      1,
      lines('Refused: the rule forbids it', 'Result: refused'),
      wroteNothing,
    ],
  ])('ends a preview with the result %s', ([_tag, preview, exitCode, stdout, stderr]) =>
    Effect.gen(function* () {
      const result = yield* capture(runDryRun(output, Effect.succeed(preview)));

      expect(result).toEqual({ exitCode, stdout, stderr });
    }),
  );

  it.effect.each([
    ['fails', Effect.fail(inputError('no plan'))],
    ['dies', Effect.die(new Error('no plan'))],
  ] as const)('ends with could-not-run when the preview %s', ([_name, preview]) =>
    Effect.gen(function* () {
      expect(yield* capture(runDryRun(output, preview))).toEqual({
        exitCode: 2,
        stdout: lines('Result: could-not-run'),
        stderr: stoppedOn('no plan'),
      });
    }),
  );
});

describe('runPublish', () => {
  const report = 'first: not sent';

  it.effect.each<[string, PublishResult<string>, number, string, string]>([
    ['done', published, 0, lines('first: landed', 'Result: done'), ''],
    [
      'drift',
      stopped(driftProblem),
      1,
      lines('Drift: the target moved', 'Result: drift'),
      wroteNothing,
    ],
    [
      'refused',
      stopped(refusedProblem),
      1,
      lines('Refused: the rule forbids it', 'Result: refused'),
      wroteNothing,
    ],
    ['drift after a write', halted('drift'), 1, lines(report, 'Result: drift'), stoppedEarly],
    ['refused after a write', halted('refused'), 1, lines(report, 'Result: refused'), stoppedEarly],
    ['failed-call', halted('failed-call'), 1, lines(report, 'Result: failed-call'), stoppedEarly],
    ['unknown', halted('unknown'), 5, lines(report, 'Result: unknown'), stoppedEarly],
  ])('ends a publish with the result %s', ([_tag, outcome, exitCode, stdout, stderr]) =>
    Effect.gen(function* () {
      const result = yield* capture(runPublish(output, Effect.succeed(outcome)));

      expect(result).toEqual({ exitCode, stdout, stderr });
    }),
  );

  it.effect.each<[ResultTag, string, number]>([
    ['done', 'could-not-run', 2],
    ['unknown', 'unknown', 5],
  ])(
    'prints the writes of a %s run whose lock stayed, and ends with %s',
    ([tag, printed, exitCode]) =>
      Effect.gen(function* () {
        const error = new PublishReleaseError({
          message: 'the lock stayed',
          reports: 'first: landed\n',
          tag,
        });

        expect(yield* capture(runPublish(output, Effect.fail(error)))).toEqual({
          exitCode,
          stdout: lines('first: landed', `Result: ${printed}`),
          stderr: stoppedOn('the lock stayed'),
        });
      }),
  );

  it.effect('ends with could-not-run when the publish fails', () =>
    Effect.gen(function* () {
      expect(yield* capture(runPublish(output, Effect.fail(inputError('no plan'))))).toEqual({
        exitCode: 2,
        stdout: lines('Result: could-not-run'),
        stderr: stoppedOn('no plan'),
      });
    }),
  );
});

describe('the redaction of a publish run', () => {
  const redacting: PublishOutput<string> = {
    ...output,
    redact: (text) => text.replaceAll('secret', 'hidden'),
  };

  const secretProblem: Problem = { kind: 'drift', text: 'the secret moved' };

  const secretReports: PublishResult<string> = {
    outcome: 'published',
    reports: [{ write: 'secret', outcome: 'landed' }],
    url: undefined,
    notes: [],
  };

  const stayedLock = new PublishReleaseError({
    message: 'the secret lock stayed',
    reports: 'secret: landed\n',
    tag: 'done',
  });

  it.effect.each<[string, Effect.Effect<number>]>([
    [
      'the preview',
      runDryRun(
        redacting,
        Effect.succeed({
          outcome: 'clear',
          url: undefined,
          notes: [],
          writes: ['secret'],
          digest: 'd',
        }),
      ),
    ],
    ['the problems of a preview', runDryRun(redacting, Effect.succeed(stopped(secretProblem)))],
    ['the reports', runPublish(redacting, Effect.succeed(secretReports))],
    ['the problems of a publish', runPublish(redacting, Effect.succeed(stopped(secretProblem)))],
    ['the message of a failure', runPublish(redacting, Effect.fail(inputError('a secret')))],
    ['the message of a defect', runDryRun(redacting, Effect.die(new Error('a secret')))],
    [
      'the reports and the message of a stayed lock',
      runPublish(redacting, Effect.fail(stayedLock)),
    ],
  ])('redacts %s', ([_name, run]) =>
    Effect.gen(function* () {
      const { stdout, stderr } = yield* capture(run);
      const printed = `${stdout}${stderr}`;

      expect(printed).toContain('hidden');
      expect(printed).not.toContain('secret');
    }),
  );
});
