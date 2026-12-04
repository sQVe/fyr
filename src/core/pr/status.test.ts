import { describe, expect, test } from 'vitest';

import type { PullRequestFacts } from './gh.ts';
import { describeStatus } from './status.ts';

const head = '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0';

const readyFacts: PullRequestFacts = {
  head,
  requiredCheckNames: ['Check', 'Changeset required'],
  checks: [
    { name: 'Check', state: 'passed' },
    { name: 'Changeset required', state: 'passed' },
  ],
  botReviews: [{ login: 'copilot-pull-request-reviewer', reviewedHead: true }],
  unresolvedThreads: 0,
  changesRequestedBy: [],
  mergeState: 'CLEAN',
  mergeable: 'MERGEABLE',
};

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
        { name: 'Check', state: 'failed' },
        { name: 'Changeset required', state: 'passed' },
      ],
    },
    verdict: 'Ready: not ready: check failed: Check',
  },
  {
    name: 'a required check still runs',
    changes: {
      checks: [
        { name: 'Check', state: 'passed' },
        { name: 'Changeset required', state: 'pending' },
      ],
    },
    verdict: 'Ready: not ready: check pending: Changeset required',
  },
  {
    name: 'a required check was skipped',
    changes: {
      checks: [
        { name: 'Check', state: 'skipped' },
        { name: 'Changeset required', state: 'passed' },
      ],
    },
    verdict: 'Ready: not ready: check skipped: Check',
  },
  {
    name: 'a required check ended neutral',
    changes: {
      checks: [
        { name: 'Check', state: 'neutral' },
        { name: 'Changeset required', state: 'passed' },
      ],
    },
    verdict: 'Ready: not ready: check neutral: Check',
  },
  {
    name: 'a required check has no report on this head',
    changes: { checks: [{ name: 'Check', state: 'passed' }] },
    verdict: 'Ready: not ready: check missing: Changeset required',
  },
  {
    name: 'one run of a required check failed and another passed',
    changes: {
      checks: [
        { name: 'Check', state: 'passed' },
        { name: 'Check', state: 'failed' },
        { name: 'Changeset required', state: 'passed' },
      ],
    },
    verdict: 'Ready: not ready: check failed: Check',
  },
  {
    name: 'a bot reviewed an earlier head only',
    changes: { botReviews: [{ login: 'copilot-pull-request-reviewer', reviewedHead: false }] },
    verdict: 'Ready: not ready: bot reviewed an earlier head only: copilot-pull-request-reviewer',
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
    name: 'the branch is behind its base',
    changes: { mergeState: 'BEHIND' },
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
    name: 'a check that is not required fails',
    changes: { mergeState: 'UNSTABLE' },
    verdict: 'Ready: not ready: merge state is UNSTABLE',
  },
  {
    name: 'several conditions fail',
    changes: {
      checks: [{ name: 'Check', state: 'failed' }],
      botReviews: [
        { login: 'copilot-pull-request-reviewer', reviewedHead: false },
        { login: 'github-actions', reviewedHead: true },
      ],
      unresolvedThreads: 2,
      changesRequestedBy: ['bob', 'alice'],
      mergeState: 'BLOCKED',
    },
    verdict:
      'Ready: not ready: check failed: Check; check missing: Changeset required; ' +
      'bot reviewed an earlier head only: copilot-pull-request-reviewer; ' +
      '2 unresolved threads; changes requested by alice; changes requested by bob; ' +
      'merge state is BLOCKED',
  },
];

describe('describeStatus', () => {
  test('prints one fact per line and the verdict when every condition holds', () => {
    const report = describeStatus(readyFacts);

    expect(report).toEqual({
      isReady: true,
      text: [
        `Head: ${head}`,
        'Checks: required',
        'Check: passed Changeset required',
        'Check: passed Check',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
        '',
      ].join('\n'),
    });
  });

  test.each(notReadyCases)('is not ready when $name', ({ changes, verdict }) => {
    const report = describeStatus({ ...readyFacts, ...changes });
    const lastLine = report.text.split('\n').at(-2);

    expect({ isReady: report.isReady, verdict: lastLine }).toEqual({ isReady: false, verdict });
  });

  test('prints a required check without a report on this head as missing', () => {
    const checkLines = linesWithPrefix({ checks: [{ name: 'Check', state: 'passed' }] }, 'Check: ');

    expect(checkLines).toEqual(['Check: missing Changeset required', 'Check: passed Check']);
  });

  test('prints every run of a required check and leaves out checks that are not required', () => {
    const checkLines = linesWithPrefix(
      {
        checks: [
          { name: 'Check', state: 'passed' },
          { name: 'Dependency review', state: 'failed' },
          { name: 'Check', state: 'failed' },
          { name: 'Changeset required', state: 'passed' },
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
      checks: [...readyFacts.checks, { name: 'Dependency review', state: 'failed' }],
    });

    expect(report.isReady).toBe(true);
  });

  test('counts every check and says so when the base branch requires none', () => {
    const report = describeStatus({
      ...readyFacts,
      requiredCheckNames: [],
      checks: [
        { name: 'Lint', state: 'passed' },
        { name: 'Build', state: 'passed' },
      ],
    });

    expect(report).toEqual({
      isReady: true,
      text: [
        `Head: ${head}`,
        'Checks: all, the base branch requires none',
        'Check: passed Build',
        'Check: passed Lint',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
        '',
      ].join('\n'),
    });
  });

  test('is not ready when the base branch requires no checks and one check fails', () => {
    const lines = linesOf({
      requiredCheckNames: [],
      checks: [
        { name: 'Lint', state: 'failed' },
        { name: 'Build', state: 'passed' },
      ],
    });

    expect(lines.at(-2)).toBe('Ready: not ready: check failed: Lint');
  });

  test('is not ready when the base branch requires no checks and none reported on this head', () => {
    const report = describeStatus({ ...readyFacts, requiredCheckNames: [], checks: [] });
    const lines = report.text.split('\n').slice(1, 3);

    expect({ isReady: report.isReady, lines }).toEqual({
      isReady: false,
      lines: [
        'Checks: all, the base branch requires none',
        'Bot review: this-head copilot-pull-request-reviewer',
      ],
    });

    expect(report.text).toContain('\nReady: not ready: no check reported on this head\n');
  });

  test('prints each bot with whether it reviewed this head, sorted as text', () => {
    const botLines = linesWithPrefix(
      {
        botReviews: [
          { login: 'github-actions', reviewedHead: true },
          { login: 'copilot-pull-request-reviewer', reviewedHead: false },
          { login: 'coderabbitai', reviewedHead: true },
          { login: 'another-bot', reviewedHead: false },
        ],
      },
      'Bot review',
    );

    expect(botLines).toEqual([
      'Bot review: earlier-head another-bot',
      'Bot review: earlier-head copilot-pull-request-reviewer',
      'Bot review: this-head coderabbitai',
      'Bot review: this-head github-actions',
    ]);
  });

  test('says so when no bot reviewed the pull request, and stays ready', () => {
    const report = describeStatus({ ...readyFacts, botReviews: [] });

    expect({ isReady: report.isReady, line: report.text.split('\n')[4] }).toEqual({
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

    expect(lines.slice(5, 9)).toEqual([
      'Threads: 2 unresolved',
      'Changes requested: none',
      'Merge state: DIRTY',
      'Mergeable: CONFLICTING',
    ]);
  });
});
