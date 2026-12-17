import { describe, expect, test } from 'vitest';

import { findResultTag } from './result.ts';
import type { ResultTag } from './result.ts';
import type { WriteReport as EngineWriteReport } from './send.ts';
import type { WriteState } from './targets.ts';

// The tag reads only the outcome of each report, so any write shape will do.
type CheckedWrite = { kind: string; state: WriteState } & Record<string, unknown>;

type WriteReport = EngineWriteReport<CheckedWrite>;

const body: CheckedWrite = { kind: 'body', state: 'planned', from: 'Old.', to: 'New.' };
const thread = { id: 'thread-1', path: 'src/cli.ts', line: 12, isResolved: false, comments: [] };
const resolve: CheckedWrite = { kind: 'resolve', state: 'planned', thread };

const report = (write: CheckedWrite, outcome: WriteReport['outcome']): WriteReport => ({
  write,
  outcome,
});

const drift = { kind: 'drift', text: 'the thread thread-1 is gone' } as const;
const refusal = { kind: 'refused', text: 'the run 47 is at attempt 2' } as const;
const noGrant = { kind: 'needs-approval', text: 'feat/read has no grant' } as const;

describe('findResultTag', () => {
  test.each<[string, Parameters<typeof findResultTag>[0], ResultTag]>([
    [
      'a dry run whose preflight passed',
      { outcome: 'clear', url: '', notes: [], writes: [], digest: '' },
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
      'a preflight whose grant does not cover the writes',
      { outcome: 'stopped', problems: [refusal, noGrant] },
      'needs-approval',
    ],
    [
      'a preflight that found drift and no grant',
      { outcome: 'stopped', problems: [noGrant, drift] },
      'drift',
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
      'a run that left a write unknown',
      {
        outcome: 'halted',
        reports: [report(body, 'unknown'), report(resolve, 'not sent')],
        reason: 'gh: HTTP 502',
        stop: 'unknown',
      },
      'unknown',
    ],
  ])('names %s', (_name, result, tag) => {
    expect(findResultTag(result)).toBe(tag);
  });
});
