import { describe, expect, test } from 'vitest';

import { choosePrevious } from './record.ts';
import type { CurrentRecord } from './record.ts';

const base = '1'.repeat(40);
const otherBase = '2'.repeat(40);
const from = '3'.repeat(40);

const makeRecord = (report: string, fields: Partial<CurrentRecord> = {}): CurrentRecord => ({
  version: 2,
  report,
  base,
  head: from,
  from: base,
  previous: null,
  status: 'complete',
  clean: true,
  independent: true,
  findings: [],
  verdicts: {},
  ...fields,
});

describe('choosePrevious', () => {
  test.each([
    { case: 'no record', records: [], expected: undefined },
    {
      case: 'only a record of another head',
      records: [makeRecord('a.md', { head: '4'.repeat(40) })],
      expected: undefined,
    },
    {
      case: 'only a record of another base',
      records: [makeRecord('a.md', { base: otherBase, from: otherBase })],
      expected: undefined,
    },
    {
      case: 'one record of that head',
      records: [makeRecord('a.md', { head: '4'.repeat(40) }), makeRecord('b.md')],
      expected: 'b.md',
    },
    {
      case: 'a clean, complete record of another base before one of that base',
      records: [
        makeRecord('a.md', { base: otherBase, from: otherBase }),
        makeRecord('b.md', { status: 'incomplete' }),
      ],
      expected: 'b.md',
    },
    {
      case: 'an incomplete record before a complete one',
      records: [makeRecord('a.md', { status: 'incomplete' }), makeRecord('b.md')],
      expected: 'b.md',
    },
    {
      case: 'a record that is not clean before a clean one',
      records: [makeRecord('a.md', { clean: false }), makeRecord('b.md')],
      expected: 'b.md',
    },
    {
      case: 'a first round and its repeat',
      records: [makeRecord('b.md'), makeRecord('b-2.md')],
      expected: 'b-2.md',
    },
    {
      case: 'two repeats',
      records: [makeRecord('b-2.md'), makeRecord('b-3.md')],
      expected: 'b-3.md',
    },
    {
      case: 'repeats past the ninth',
      records: [makeRecord('b-10.md'), makeRecord('b-9.md'), makeRecord('b-11.md')],
      expected: 'b-11.md',
    },
    {
      case: 'a later repeat that is not clean before an earlier clean one',
      records: [makeRecord('b-3.md', { clean: false }), makeRecord('b-2.md')],
      expected: 'b-2.md',
    },
    {
      case: 'a later repeat that lost independence before an earlier independent one',
      records: [makeRecord('b-3.md', { independent: false }), makeRecord('b-2.md')],
      expected: 'b-2.md',
    },
    {
      case: 'only records the merge check ignores',
      records: [makeRecord('b.md', { clean: false }), makeRecord('a.md', { status: 'incomplete' })],
      expected: 'a.md',
    },
  ])('picks from $case', ({ records, expected }) => {
    expect(choosePrevious(records, { base, from })?.report).toBe(expected);
  });
});
