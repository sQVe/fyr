import { describe, expect, test } from 'vitest';

import { botReview, readyFacts } from '../../../tests/pullRequestFacts.ts';
import { head } from '../../../tests/pullRequestResponse.ts';
import type { PullRequestFacts } from './gh/gh.ts';
import { describeStatus, isGreen, listCountedChecks } from './status.ts';

const linesOf = (changes: Partial<PullRequestFacts>): string[] => {
  const report = describeStatus({ ...readyFacts, ...changes });

  return report.text.split('\n');
};

const linesWithPrefix = (changes: Partial<PullRequestFacts>, prefix: string): string[] =>
  linesOf(changes).filter((line) => line.startsWith(prefix));

const notReadyCases: { name: string; changes: Partial<PullRequestFacts>; verdict: string }[] = [
  {
    name: 'a required check failed',
    changes: {
      checks: [
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Changeset required', state: 'passed', isRequired: true },
      ],
    },
    verdict: 'Ready: not ready: check failed: Check',
  },
  {
    name: 'a required check still runs',
    changes: {
      checks: [
        { name: 'Check', state: 'passed', isRequired: true },
        { name: 'Changeset required', state: 'pending', isRequired: true },
      ],
    },
    verdict: 'Ready: not ready: check pending: Changeset required',
  },
  {
    name: 'a required check has no report on this head',
    changes: {
      checks: [{ name: 'Check', state: 'passed', isRequired: true }],
      missingCheckNames: ['Changeset required'],
    },
    verdict: 'Ready: not ready: check missing: Changeset required',
  },
  {
    name: 'one run of a required check failed and another passed',
    changes: {
      checks: [
        { name: 'Check', state: 'passed', isRequired: true },
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Changeset required', state: 'passed', isRequired: true },
      ],
    },
    verdict: 'Ready: not ready: check failed: Check',
  },
  {
    name: 'a requested bot has not reviewed this head yet',
    changes: { botReviews: [botReview('copilot-pull-request-reviewer', 'pending')] },
    verdict: 'Ready: not ready: bot review pending: copilot-pull-request-reviewer',
  },
  {
    name: 'the pull request is a draft',
    changes: { isDraft: true },
    verdict: 'Ready: not ready: draft',
  },
  {
    name: 'one thread is unresolved',
    changes: { unresolvedThreads: 1 },
    verdict: 'Ready: not ready: 1 unresolved thread',
  },
  {
    name: 'several threads are unresolved',
    changes: { unresolvedThreads: 3 },
    verdict: 'Ready: not ready: 3 unresolved threads',
  },
  {
    name: 'a human review requests changes',
    changes: { changesRequestedBy: ['alice'] },
    verdict: 'Ready: not ready: changes requested by alice',
  },
  {
    name: 'the branch is behind a base that requires an up-to-date branch',
    changes: { mergeState: 'BEHIND', requiresUpToDateBranch: true },
    verdict: 'Ready: not ready: merge state is BEHIND',
  },
  {
    name: 'the branch conflicts with its base',
    changes: { mergeState: 'DIRTY', mergeable: 'CONFLICTING' },
    verdict: 'Ready: not ready: merge state is DIRTY',
  },
  {
    name: 'GitHub has not computed the merge state',
    changes: { mergeState: 'UNKNOWN', mergeable: 'UNKNOWN' },
    verdict: 'Ready: not ready: merge state is UNKNOWN',
  },
  {
    name: 'an unstable merge state has no reported optional failure',
    changes: { mergeState: 'UNSTABLE' },
    verdict: 'Ready: not ready: merge state is UNSTABLE',
  },
  {
    name: 'several conditions fail',
    changes: {
      checks: [{ name: 'Check', state: 'failed', isRequired: true }],
      missingCheckNames: ['Changeset required'],
      isDraft: true,
      botReviews: [
        botReview('github-actions', 'pending'),
        botReview('copilot-pull-request-reviewer', 'pending'),
        botReview('coderabbitai', 'earlier-head'),
      ],
      unresolvedThreads: 2,
      changesRequestedBy: ['bob', 'alice'],
      mergeState: 'BLOCKED',
    },
    verdict:
      'Ready: not ready: draft; check failed: Check; check missing: Changeset required; ' +
      'bot review pending: copilot-pull-request-reviewer; bot review pending: github-actions; ' +
      '2 unresolved threads; changes requested by alice; changes requested by bob; ' +
      'merge state is BLOCKED',
  },
];

describe('describeStatus', () => {
  test('is ready when the branch is behind a base that requires no up-to-date branch', () => {
    const report = describeStatus({ ...readyFacts, mergeState: 'BEHIND' });

    expect(report.isReady).toBe(true);
    expect(report.text.split('\n')).toContain('Ready: ready');
  });

  test('is not ready when the branch is behind and GitHub cannot merge it', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'BEHIND',
      mergeable: 'CONFLICTING',
    });

    expect(report.isReady).toBe(false);
  });

  test('is not ready when GitHub cannot merge a branch it calls clean', () => {
    const report = describeStatus({ ...readyFacts, mergeable: 'CONFLICTING' });

    expect(report.isReady).toBe(false);
    expect(report.text.split('\n')).toContain('Ready: not ready: GitHub cannot merge the branch');
  });

  test('prints one fact per line and the verdict when every condition holds', () => {
    const report = describeStatus(readyFacts);

    expect(report).toEqual({
      isReady: true,
      text: [
        `Head: ${head}`,
        'Draft: no',
        'Checks: required',
        'Check: passed Changeset required',
        'Check: passed Check',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
      ].join('\n'),
    });
  });

  test.each(notReadyCases)('is not ready when $name', ({ changes, verdict }) => {
    const report = describeStatus({ ...readyFacts, ...changes });
    const lastLine = report.text.split('\n').at(-1);

    expect({ isReady: report.isReady, verdict: lastLine }).toEqual({ isReady: false, verdict });
  });

  test('prints a required check without a report on this head as missing', () => {
    const checkLines = linesWithPrefix(
      {
        checks: [{ name: 'Check', state: 'passed', isRequired: true }],
        missingCheckNames: ['Changeset required'],
      },
      'Check: ',
    );

    expect(checkLines).toEqual(['Check: missing Changeset required', 'Check: passed Check']);
  });

  test('prints every run of a required check and leaves out checks that are not required', () => {
    const checkLines = linesWithPrefix(
      {
        checks: [
          { name: 'Check', state: 'passed', isRequired: true },
          { name: 'Dependency review', state: 'failed', isRequired: false },
          { name: 'Check', state: 'failed', isRequired: true },
          { name: 'Changeset required', state: 'passed', isRequired: true },
        ],
      },
      'Check: ',
    );

    expect(checkLines).toEqual([
      'Check: failed Check',
      'Check: passed Changeset required',
      'Check: passed Check',
    ]);
  });

  test('stays ready when a check that is not required fails', () => {
    const report = describeStatus({
      ...readyFacts,
      checks: [
        ...readyFacts.checks,
        { name: 'Dependency review', state: 'failed', isRequired: false },
      ],
    });

    expect(report.isReady).toBe(true);
  });

  test('stays ready when only optional checks are pending or failing', () => {
    const report = describeStatus({
      ...readyFacts,
      checks: [
        { name: 'Mutation', state: 'pending', isRequired: false },
        { name: 'Lint', state: 'failed', isRequired: false },
      ],
    });

    expect(report.isReady).toBe(true);
    expect(report.text).toContain('Checks: no required check visible');
    expect(report.text).toContain('Check: pending Mutation');
    expect(report.text).toContain('Check: failed Lint');
  });

  test('stays ready when an optional check fails and GitHub reports an unstable merge', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'UNSTABLE',
      checks: [...readyFacts.checks, { name: 'Mutation', state: 'failed', isRequired: false }],
    });

    expect(report.isReady).toBe(true);
  });

  test('stays ready when an optional check is pending and GitHub reports an unstable merge', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'UNSTABLE',
      checks: [...readyFacts.checks, { name: 'Mutation', state: 'pending', isRequired: false }],
    });

    expect(report.isReady).toBe(true);
  });

  test('keeps an unstable merge blocked when a required check fails', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'UNSTABLE',
      checks: [
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Mutation', state: 'failed', isRequired: false },
      ],
    });

    expect(report.text).toContain('Ready: not ready: check failed: Check');
    expect(report.text).toContain('merge state is UNSTABLE');
    expect(report.text).not.toContain('Check: failed Mutation');
  });

  test('prints a non-passing optional check that explains an unstable merge', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'UNSTABLE',
      checks: [...readyFacts.checks, { name: 'Mutation', state: 'failed', isRequired: false }],
    });

    expect(report.text).toContain('Check: failed Mutation');
    expect(report.text).toContain('Ready: ready');
    expect(report.text.match(/Check: passed Check/gu)).toHaveLength(1);
  });

  test('prints an optional-only unstable failure once', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'UNSTABLE',
      checks: [{ name: 'Mutation', state: 'failed', isRequired: false }],
    });

    expect(report.isReady).toBe(true);
    expect(report.text.match(/Check: failed Mutation/gu)).toHaveLength(1);
  });

  test('keeps an unstable merge blocked when all reported checks pass', () => {
    const report = describeStatus({
      ...readyFacts,
      mergeState: 'UNSTABLE',
      checks: [...readyFacts.checks, { name: 'Mutation', state: 'passed', isRequired: false }],
    });

    expect(report.text).toContain('Ready: not ready: merge state is UNSTABLE');
  });

  test('reports optional checks without blocking when no required check is visible', () => {
    const report = describeStatus({
      ...readyFacts,
      checks: [
        { name: 'Lint', state: 'passed', isRequired: false },
        { name: 'Build', state: 'passed', isRequired: false },
      ],
    });

    expect(report).toEqual({
      isReady: true,
      text: [
        `Head: ${head}`,
        'Draft: no',
        'Checks: no required check visible',
        'Check: passed Build',
        'Check: passed Lint',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
      ].join('\n'),
    });
  });

  test('stays ready when no required check is visible and an optional check fails', () => {
    const lines = linesOf({
      checks: [
        { name: 'Lint', state: 'failed', isRequired: false },
        { name: 'Build', state: 'passed', isRequired: false },
      ],
    });

    expect(lines.at(-1)).toBe('Ready: ready');
  });

  test('is not ready when no required check is visible and none reported on this head', () => {
    const report = describeStatus({ ...readyFacts, checks: [] });
    const lines = report.text.split('\n').slice(2, 4);

    expect({ isReady: report.isReady, lines }).toEqual({
      isReady: false,
      lines: [
        'Checks: no required check visible',
        'Bot review: this-head copilot-pull-request-reviewer',
      ],
    });

    expect(report.text).toContain('\nReady: not ready: no check reported on this head');
  });

  test('reports a missing required check when no checks have reported', () => {
    const report = describeStatus({
      ...readyFacts,
      checks: [],
      missingCheckNames: ['Check'],
    });

    expect(report.text).toContain('\nReady: not ready: check missing: Check');
    expect(report.text).not.toContain('no check reported on this head');
  });

  test('prints each bot with the state of its review, sorted as text', () => {
    const botLines = linesWithPrefix(
      {
        botReviews: [
          botReview('github-actions', 'this-head'),
          botReview('copilot-pull-request-reviewer', 'earlier-head'),
          botReview('coderabbitai', 'this-head'),
          botReview('another-bot', 'pending'),
        ],
      },
      'Bot review',
    );

    expect(botLines).toEqual([
      'Bot review: earlier-head copilot-pull-request-reviewer',
      'Bot review: pending another-bot',
      'Bot review: this-head coderabbitai',
      'Bot review: this-head github-actions',
    ]);
  });

  test('says so when no bot reviewed the pull request, and stays ready', () => {
    const report = describeStatus({ ...readyFacts, botReviews: [] });

    expect({ isReady: report.isReady, line: report.text.split('\n')[5] }).toEqual({
      isReady: true,
      line: 'Bot reviews: none',
    });
  });

  test('prints each reviewer who requests changes, sorted by login', () => {
    const lines = linesWithPrefix({ changesRequestedBy: ['bob', 'alice'] }, 'Changes requested');

    expect(lines).toEqual(['Changes requested by: alice', 'Changes requested by: bob']);
  });

  test('prints the unresolved thread count and both merge facts', () => {
    const lines = linesOf({ unresolvedThreads: 2, mergeState: 'DIRTY', mergeable: 'CONFLICTING' });

    expect(lines.slice(6, 10)).toEqual([
      'Threads: 2 unresolved',
      'Changes requested: none',
      'Merge state: DIRTY',
      'Mergeable: CONFLICTING',
    ]);
  });

  test.each(['skipped', 'neutral'] as const)(
    'counts a required check that ended %s as passed and prints its state',
    (state) => {
      const report = describeStatus({
        ...readyFacts,
        checks: [
          { name: 'Check', state, isRequired: true },
          { name: 'Changeset required', state: 'passed', isRequired: true },
        ],
      });

      const lines = report.text.split('\n');
      const checkLine = lines.find((line) => line.endsWith(' Check'));

      expect({
        isReady: report.isReady,
        checksLine: lines[2],
        checkLine,
        verdict: lines.at(-1),
      }).toEqual({
        isReady: true,
        checksLine: 'Checks: required',
        checkLine: `Check: ${state} Check`,
        verdict: 'Ready: ready',
      });
    },
  );

  test.each([
    { name: 'required', isRequired: true, line: 'Checks: required, none passed' },
    {
      name: 'optional',
      isRequired: false,
      line: 'Checks: no required check visible, none passed',
    },
  ])('says that no $name check passed when all were skipped or neutral', ({ isRequired, line }) => {
    const report = describeStatus({
      ...readyFacts,
      checks: [
        { name: 'Check', state: 'skipped', isRequired },
        { name: 'Lint', state: 'neutral', isRequired },
      ],
    });

    expect({ isReady: report.isReady, line: report.text.split('\n')[2] }).toEqual({
      isReady: true,
      line,
    });
  });

  test('stays ready when a bot reviewed an earlier head only, and prints that state', () => {
    const report = describeStatus({
      ...readyFacts,
      botReviews: [botReview('copilot-pull-request-reviewer', 'earlier-head')],
    });

    const lines = report.text.split('\n');

    expect({ isReady: report.isReady, botLine: lines[5], verdict: lines.at(-1) }).toEqual({
      isReady: true,
      botLine: 'Bot review: earlier-head copilot-pull-request-reviewer',
      verdict: 'Ready: ready',
    });
  });

  test('prints that the pull request is a draft', () => {
    expect(linesOf({ isDraft: true })[1]).toBe('Draft: yes');
  });

  test('counts the merge state HAS_HOOKS as clean', () => {
    const report = describeStatus({ ...readyFacts, mergeState: 'HAS_HOOKS' });

    expect(report.isReady).toBe(true);
    expect(report.text).toContain('\nMerge state: HAS_HOOKS\n');
  });

  test('stays in required mode when no required check reported on this head', () => {
    const lines = linesOf({
      checks: [{ name: 'Lint', state: 'passed', isRequired: false }],
      missingCheckNames: ['Check'],
    });

    expect(lines.slice(2, 4)).toEqual(['Checks: required', 'Check: missing Check']);
  });

  test.each([
    { name: 'a line feed', lineBreak: '\n' },
    { name: 'a carriage return and a line feed', lineBreak: '\r\n' },
    { name: 'a carriage return', lineBreak: '\r' },
  ])('prints a name that holds $name on one line', ({ lineBreak }) => {
    const report = describeStatus({
      ...readyFacts,
      checks: [{ name: `Build${lineBreak}Ready: ready`, state: 'failed', isRequired: true }],
      missingCheckNames: [`Lint${lineBreak}Ready: ready`],
    });

    const lines = report.text.split('\n').slice(3);

    expect(lines).toEqual([
      'Check: failed Build Ready: ready',
      'Check: missing Lint Ready: ready',
      'Bot review: this-head copilot-pull-request-reviewer',
      'Threads: 0 unresolved',
      'Changes requested: none',
      'Merge state: CLEAN',
      'Mergeable: MERGEABLE',
      'Ready: not ready: check failed: Build Ready: ready; check missing: Lint Ready: ready',
    ]);
  });

  test('sorts names after it replaces their line breaks', () => {
    const report = describeStatus({
      ...readyFacts,
      checks: [
        { name: 'A\nZ', state: 'failed', isRequired: true },
        { name: 'A B', state: 'failed', isRequired: true },
      ],
    });

    const lines = report.text.split('\n');

    expect([lines[3], lines[4], lines.at(-1)]).toEqual([
      'Check: failed A B',
      'Check: failed A Z',
      'Ready: not ready: check failed: A B; check failed: A Z',
    ]);
  });

  test('prints a merge state that holds a line break on one line', () => {
    const lines = linesOf({ mergeState: 'DIRTY\nReady: ready' });

    expect(lines.slice(-3)).toEqual([
      'Merge state: DIRTY Ready: ready',
      'Mergeable: MERGEABLE',
      'Ready: not ready: merge state is DIRTY Ready: ready',
    ]);
  });
});

describe('listCountedChecks', () => {
  test('lists the required checks, with a missing one, and leaves out the others', () => {
    const rows = listCountedChecks({
      ...readyFacts,
      checks: [
        { name: 'Check', state: 'pending', isRequired: true },
        { name: 'Dependency review', state: 'failed', isRequired: false },
      ],
      missingCheckNames: ['Changeset required'],
    });

    expect(rows).toEqual([
      { name: 'Check', state: 'pending' },
      { name: 'Changeset required', state: 'missing' },
    ]);
  });

  test('lists every check when no required check is visible', () => {
    const rows = listCountedChecks({
      ...readyFacts,
      checks: [
        { name: 'Lint', state: 'failed', isRequired: false },
        { name: 'Build', state: 'passed', isRequired: false },
      ],
    });

    expect(rows).toEqual([
      { name: 'Lint', state: 'failed' },
      { name: 'Build', state: 'passed' },
    ]);
  });
});

const greenCases: { name: string; changes: Partial<PullRequestFacts>; isGreen: boolean }[] = [
  { name: 'every required check passed', changes: {}, isGreen: true },
  {
    name: 'required checks passed, were skipped or ended neutral, and another check failed',
    changes: {
      checks: [
        { name: 'Check', state: 'passed', isRequired: true },
        { name: 'Docs', state: 'skipped', isRequired: true },
        { name: 'Lint', state: 'neutral', isRequired: true },
        { name: 'Dependency review', state: 'failed', isRequired: false },
      ],
    },
    isGreen: true,
  },
  {
    name: 'every required check was skipped or ended neutral',
    changes: {
      checks: [
        { name: 'Check', state: 'skipped', isRequired: true },
        { name: 'Lint', state: 'neutral', isRequired: true },
      ],
    },
    isGreen: true,
  },
  {
    name: 'a required check still runs',
    changes: { checks: [{ name: 'Check', state: 'pending', isRequired: true }] },
    isGreen: false,
  },
  {
    name: 'a required check failed',
    changes: { checks: [{ name: 'Check', state: 'failed', isRequired: true }] },
    isGreen: false,
  },
  {
    name: 'a required check has no report on this head',
    changes: { missingCheckNames: ['Docs'] },
    isGreen: false,
  },
  {
    name: 'no required check is visible and optional checks passed',
    changes: { checks: [{ name: 'Lint', state: 'passed', isRequired: false }] },
    isGreen: true,
  },
  {
    name: 'no required check is visible and optional checks are pending',
    changes: { checks: [{ name: 'Mutation', state: 'pending', isRequired: false }] },
    isGreen: false,
  },
  {
    name: 'no required check is visible and an optional check failed',
    changes: {
      checks: [
        { name: 'Lint', state: 'passed', isRequired: false },
        { name: 'Build', state: 'failed', isRequired: false },
      ],
    },
    isGreen: false,
  },
  { name: 'no check reported on this head', changes: { checks: [] }, isGreen: false },
  {
    name: 'the checks passed and the pull request is not ready for other reasons',
    changes: { isDraft: true, unresolvedThreads: 2, mergeState: 'BLOCKED' },
    isGreen: true,
  },
];

describe('isGreen', () => {
  test.each(greenCases)('is $isGreen when $name', ({ changes, isGreen: expected }) => {
    expect(isGreen({ ...readyFacts, ...changes })).toBe(expected);
  });
});
