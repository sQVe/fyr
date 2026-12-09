import { describe, expect, test } from 'vitest';

import { choosePrevious } from './record.ts';
import type { ReviewRecord } from './record.ts';

const base = '1'.repeat(40);
const from = '3'.repeat(40);

const makeRecord = (report: string, fields: Partial<ReviewRecord> = {}): ReviewRecord => ({
  report,
  base,
  head: from,
  from: base,
  previous: null,
  status: 'complete',
  clean: true,
  findings: [],
  verdicts: {},
  ...fields,
});

describe('choosePrevious', () => {
  test.each([
    { case: 'no record', records: [], expected: undefined },
    {
      case: 'only a record of another head',
      records: [makeRecord('a.md', { head: '2'.repeat(40) })],
      expected: undefined,
    },
    {
      case: 'one record of that head',
      records: [makeRecord('a.md', { head: '2'.repeat(40) }), makeRecord('b.md')],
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
      case: 'two clean, complete records',
      records: [makeRecord('b-2.md'), makeRecord('b.md')],
      expected: 'b-2.md',
    },
    {
      case: 'only records the merge check ignores',
      records: [makeRecord('b.md', { clean: false }), makeRecord('a.md', { status: 'incomplete' })],
      expected: 'a.md',
    },
  ])('picks from $case', ({ records, expected }) => {
    expect(choosePrevious(records, from)?.report).toBe(expected);
  });
});
