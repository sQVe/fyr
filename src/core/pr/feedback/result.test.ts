import { describe, expect, test } from 'vitest';

import { findExitCode, findResultTag } from './result.ts';
import type { ResultTag } from './result.ts';
import type { WriteReport } from './send.ts';
import type { CheckedWrite } from './targets.ts';

const body: CheckedWrite = { kind: 'body', state: 'planned', from: 'Old.', to: 'New.' };
const thread = { id: 'thread-1', path: 'src/cli.ts', line: 12, isResolved: false, comments: [] };
const resolve: CheckedWrite = { kind: 'resolve', state: 'planned', thread };

const report = (write: CheckedWrite, outcome: WriteReport['outcome']): WriteReport => ({
  write,
  outcome,
});

const drift = { kind: 'drift', text: 'the thread thread-1 is gone' } as const;
const refusal = { kind: 'refused', text: 'the run 47 is at attempt 2' } as const;

describe('findResultTag', () => {
  test.each<[string, Parameters<typeof findResultTag>[0], ResultTag]>([
    [
      'a dry run whose preflight passed',
      { outcome: 'clear', url: '', writes: [], digest: '' },
      'previewed',
    ],
    [
      'a run whose every write landed or was in place',
      { outcome: 'published', reports: [report(body, 'landed'), report(resolve, 'already')] },
      'done',
    ],
    ['a preflight that found drift', { outcome: 'stopped', problems: [drift] }, 'drift'],
    [
      'a preflight that found drift and a refusal',
      { outcome: 'stopped', problems: [refusal, drift] },
      'drift',
    ],
    [
      'a preflight that found only refusals',
      { outcome: 'stopped', problems: [refusal] },
      'refused',
    ],
    [
      'a run that stopped on drift after a write',
      {
        outcome: 'halted',
        reports: [report(body, 'landed'), report(resolve, 'not sent')],
        reason: drift.text,
        stop: 'drift',
      },
      'drift',
    ],
    [
      'a run that stopped on a refusal after a write',
      {
        outcome: 'halted',
        reports: [report(body, 'not sent')],
        reason: refusal.text,
        stop: 'refused',
      },
      'refused',
    ],
    [
      'a run that stopped on a failed call whose every outcome is known',
      {
        outcome: 'halted',
        reports: [report(body, 'landed'), report(resolve, 'not sent')],
        reason: 'gh: HTTP 502',
        stop: 'failed-call',
      },
      'failed-call',
    ],
    [
      'a run that left a write unknown, whatever stopped it',
      {
        outcome: 'halted',
        reports: [report(body, 'unknown'), report(resolve, 'not sent')],
        reason: 'the head moved',
        stop: 'drift',
      },
      'unknown',
    ],
  ])('names %s', (_name, result, tag) => {
    expect(findResultTag(result)).toBe(tag);
  });
});

describe('findExitCode', () => {
  test('says who acts next for each tag', () => {
    const tags: ResultTag[] = [
      'previewed',
      'done',
      'drift',
      'refused',
      'failed-call',
      'unknown',
      'could-not-run',
    ];

    expect(tags.map(findExitCode)).toEqual([0, 0, 1, 1, 1, 5, 2]);
  });
});
