import { describe, expect, test } from 'vitest';

import { botReview, readyFacts } from '../../../tests/pullRequestFacts.ts';
import { baseHead, earlierHead, head } from '../../../tests/pullRequestResponse.ts';
import {
  findBaseMoveToCompare,
  listEvents,
  reportRead,
  takeNextSnapshot,
  takeSnapshot,
  takeStartSnapshot,
} from './events.ts';
import type { ReadReport } from './events.ts';
import type { Activity, BaseChanges, BotReview, PullRequestFacts } from './gh/gh.ts';

type Changes = Partial<PullRequestFacts>;

const unknownBaseChanges: BaseChanges = { outcome: 'unknown' };

const earlierBaseHead = '8d5d440d6b7802a899220ed134f646d3dbbda777';

// The events of a read that finds `after`, when the read before it found `before`. Both are laid
// over the facts of a pull request that is ready. The base branch changed `baseChanges` between
// any two of its heads.
const eventsBetween = (before: Changes, after: Changes, baseChanges: string[] = []): string[] => {
  const previous = takeSnapshot({ ...readyFacts, ...before });

  return listEvents(
    previous,
    { ...readyFacts, ...after },
    { outcome: 'listed', files: baseChanges },
  );
};

const movedBase: Changes = { baseHead: earlierBaseHead };

const pendingChecks: Changes = {
  checks: [
    { name: 'Check', state: 'pending', isRequired: true },
    { name: 'Changeset required', state: 'pending', isRequired: true },
  ],
};

describe('takeSnapshot', () => {
  test('keeps what a later read is compared with', () => {
    const snapshot = takeSnapshot({
      ...readyFacts,
      state: 'merged',
      mergeState: 'UNKNOWN',
      checks: [
        { name: 'Check', state: 'failed', isRequired: true, appId: 15_368 },
        { name: 'Dependency review', state: 'passed', isRequired: false },
      ],
      missingCheckNames: ['Changeset required'],
      botReviews: [
        botReview('copilot-pull-request-reviewer', 'this-head', ['review-2', 'review-3']),
        botReview('github-actions', 'pending', ['review-1']),
        botReview('coderabbitai', 'earlier-head'),
      ],
      activityByOthers: [
        { kind: 'comment', id: 'comment-1', login: 'alice' },
        { kind: 'review', id: 'review-1', login: 'bob', state: 'APPROVED' },
      ],
    });

    expect(snapshot).toEqual({
      head,
      baseHead,
      state: 'merged',
      mergeState: 'UNKNOWN',
      checks: [
        { name: 'Check', state: 'failed', appId: 15_368 },
        { name: 'Changeset required', state: 'missing' },
      ],
      botReviewIds: ['review-2', 'review-3', 'review-1'],
      activityIds: ['comment-1', 'review-1'],
    });
  });
});

describe('takeStartSnapshot', () => {
  test.each(['open', 'merged', 'closed'] as const)(
    'keeps what a first snapshot of a read keeps, as of a pull request that is open, when it is %s',
    (state) => {
      const facts: PullRequestFacts = { ...readyFacts, state, mergeState: 'DIRTY' };

      expect(takeStartSnapshot(facts)).toEqual({ ...takeSnapshot(facts), state: 'open' });
    },
  );
});

const withBots = (...botReviews: BotReview[]): PullRequestFacts => ({ ...readyFacts, botReviews });

describe('takeNextSnapshot', () => {
  const bot = 'github-actions';

  test('leaves out a review that a bot first shows while it is asked, so the read that finds the bot asked no longer reports it', () => {
    const asked = withBots(botReview(bot, 'pending', ['review-1']));
    const askedAfterReview = withBots(botReview(bot, 'pending', ['review-1', 'review-2']));
    const cleared = withBots(botReview(bot, 'this-head', ['review-1', 'review-2']));
    const snapshot = takeNextSnapshot(takeSnapshot(asked), askedAfterReview);

    const events = listEvents(snapshot, cleared, unknownBaseChanges);

    expect({ ids: snapshot.botReviewIds, events }).toEqual({
      ids: ['review-1'],
      events: [`Bot review: this-head ${bot}`],
    });
  });

  test('keeps each review of a bot that is asked no longer', () => {
    const asked = withBots(botReview(bot, 'pending', []));

    const reviewed = withBots(
      botReview(bot, 'this-head', ['review-1']),
      botReview('coderabbitai', 'earlier-head'),
    );

    const snapshot = takeNextSnapshot(takeSnapshot(asked), reviewed);

    expect(snapshot.botReviewIds).toEqual(['review-1']);
  });

  test('leaves out a review of a new head that a bot shows while it is asked', () => {
    const earlier = takeSnapshot({
      ...withBots(botReview(bot, 'this-head', ['review-1'])),
      head: earlierHead,
    });

    const snapshot = takeNextSnapshot(earlier, withBots(botReview(bot, 'pending', ['review-2'])));

    expect(snapshot.botReviewIds).toEqual([]);
  });

  test('keeps everything else that a first snapshot of the read keeps', () => {
    const facts: PullRequestFacts = {
      ...readyFacts,
      mergeState: 'BEHIND',
      activityByOthers: [{ kind: 'comment', id: 'comment-1', login: 'alice' }],
    };

    expect(takeNextSnapshot(takeSnapshot(readyFacts), facts)).toEqual(takeSnapshot(facts));
  });
});

describe('listEvents', () => {
  test('reports nothing when the pull request did not change', () => {
    expect(eventsBetween({}, {})).toEqual([]);
  });

  test('reports that the head moved', () => {
    const events = eventsBetween(
      { head: earlierHead, checks: [], botReviews: [] },
      { checks: [], botReviews: [] },
    );

    expect(events).toEqual([`Head: ${head}`]);
  });

  test('reports that all checks finished after the last one, sorted as text', () => {
    const events = eventsBetween(pendingChecks, {
      checks: [
        { name: 'Check', state: 'passed', isRequired: true },
        { name: 'Changeset required', state: 'failed', isRequired: true },
      ],
    });

    expect(events).toEqual([
      'Check: failed Changeset required',
      'Check: passed Check',
      'Checks: finished',
    ]);
  });

  test('reports only the check that finished since the read before', () => {
    const events = eventsBetween(
      {
        checks: [
          { name: 'Check', state: 'passed', isRequired: true },
          { name: 'Changeset required', state: 'pending', isRequired: true },
        ],
      },
      {},
    );

    expect(events).toEqual(['Check: passed Changeset required', 'Checks: finished']);
  });

  test('does not count the checks as finished while a required one has no report', () => {
    const events = eventsBetween(pendingChecks, { missingCheckNames: ['Docs'] });

    expect(events).toEqual(['Check: passed Changeset required', 'Check: passed Check']);
  });

  test('reports nothing when a check starts again', () => {
    const events = eventsBetween(
      { checks: [{ name: 'Check', state: 'failed', isRequired: true }] },
      { checks: [{ name: 'Check', state: 'pending', isRequired: true }] },
    );

    expect(events).toEqual([]);
  });

  test('reports a check that ends as before after it ran again', () => {
    const failed: Changes = { checks: [{ name: 'Check', state: 'failed', isRequired: true }] };
    const pending: Changes = { checks: [{ name: 'Check', state: 'pending', isRequired: true }] };

    expect(eventsBetween(pending, failed)).toEqual(['Check: failed Check', 'Checks: finished']);
  });

  test('reports the checks of a new head, also when they ended as on the head before', () => {
    const events = eventsBetween({ head: earlierHead }, {});

    expect(events).toEqual([
      `Head: ${head}`,
      'Check: passed Changeset required',
      'Check: passed Check',
      'Checks: finished',
      'Bot review: this-head copilot-pull-request-reviewer',
    ]);
  });

  test('ignores a check that does not count', () => {
    const events = eventsBetween(
      {},
      { checks: [...readyFacts.checks, { name: 'Lint', state: 'failed', isRequired: false }] },
    );

    expect(events).toEqual([]);
  });

  test('reports an optional check failure event when no required check is visible', () => {
    const events = eventsBetween(
      { checks: [{ name: 'Lint', state: 'pending', isRequired: false }] },
      { checks: [{ name: 'Lint', state: 'failed', isRequired: false }] },
    );

    expect(events).toEqual(['Check: failed Lint', 'Checks: finished']);
  });

  test('reports a check that finished while a check of another app with its name had finished before', () => {
    const lint = { name: 'Lint', state: 'pending', isRequired: false } as const;

    const events = eventsBetween(
      {
        checks: [
          { name: 'Build', state: 'passed', isRequired: false, appId: 1 },
          { name: 'Build', state: 'pending', isRequired: false, appId: 2 },
          lint,
        ],
      },
      {
        checks: [
          { name: 'Build', state: 'passed', isRequired: false, appId: 1 },
          { name: 'Build', state: 'passed', isRequired: false, appId: 2 },
          lint,
        ],
      },
    );

    expect(events).toEqual(['Check: passed Build']);
  });

  test('reports a check without an app that finished as a check of an app with its name did', () => {
    const events = eventsBetween(
      {
        checks: [
          { name: 'Build', state: 'failed', isRequired: true, appId: 1 },
          { name: 'Build', state: 'pending', isRequired: true },
        ],
      },
      {
        checks: [
          { name: 'Build', state: 'failed', isRequired: true, appId: 1 },
          { name: 'Build', state: 'failed', isRequired: true },
        ],
      },
    );

    expect(events).toEqual(['Check: failed Build', 'Checks: finished']);
  });

  test('reports each of two checks of one name that finished since the read before, one per app', () => {
    const lint = { name: 'Lint', state: 'pending', isRequired: false } as const;

    const events = eventsBetween(
      {
        checks: [
          { name: 'Build', state: 'pending', isRequired: false, appId: 1 },
          { name: 'Build', state: 'pending', isRequired: false, appId: 2 },
          { name: 'Build', state: 'pending', isRequired: false },
          lint,
        ],
      },
      {
        checks: [
          { name: 'Build', state: 'failed', isRequired: false, appId: 1 },
          { name: 'Build', state: 'failed', isRequired: false, appId: 2 },
          { name: 'Build', state: 'passed', isRequired: false },
          { name: 'Build', state: 'failed', isRequired: false, appId: 2 },
          lint,
        ],
      },
    );

    expect(events).toEqual(['Check: failed Build', 'Check: failed Build', 'Check: passed Build']);
  });

  test('reports two runs that share a name and a result once', () => {
    const events = eventsBetween(pendingChecks, {
      checks: [
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Changeset required', state: 'pending', isRequired: true },
      ],
    });

    expect(events).toEqual(['Check: failed Check']);
  });

  test('does not report that no check exists as all checks finished', () => {
    const events = eventsBetween(pendingChecks, { checks: [] });

    expect(events).toEqual([]);
  });

  test('reports a bot that finished its review of the head', () => {
    const events = eventsBetween(
      {
        botReviews: [
          botReview('copilot-pull-request-reviewer', 'pending'),
          botReview('github-actions', 'earlier-head'),
          botReview('coderabbitai', 'this-head'),
        ],
      },
      {
        botReviews: [
          botReview('github-actions', 'this-head'),
          botReview('copilot-pull-request-reviewer', 'this-head'),
          botReview('coderabbitai', 'this-head'),
        ],
      },
    );

    expect(events).toEqual([
      'Bot review: this-head copilot-pull-request-reviewer',
      'Bot review: this-head github-actions',
    ]);
  });

  test('reports a bot that reviewed the head again since the read before', () => {
    const events = eventsBetween(
      { botReviews: [botReview('github-actions', 'this-head', ['review-1'])] },
      { botReviews: [botReview('github-actions', 'this-head', ['review-1', 'review-2'])] },
    );

    expect(events).toEqual(['Bot review: this-head github-actions']);
  });

  test('reports nothing when a bot that was asked again is asked no longer', () => {
    const reviewed: Changes = {
      botReviews: [botReview('github-actions', 'this-head', ['review-1'])],
    };

    const askedAgain: Changes = {
      botReviews: [botReview('github-actions', 'pending', ['review-1'])],
    };

    expect(eventsBetween(reviewed, askedAgain)).toEqual([]);
    expect(eventsBetween(askedAgain, reviewed)).toEqual([]);
  });

  test('reports each new review of the head, also when one bot wrote two since the read before', () => {
    const events = eventsBetween(
      {
        botReviews: [
          botReview('github-actions', 'this-head', ['review-1']),
          botReview('coderabbitai', 'pending'),
        ],
      },
      {
        botReviews: [
          botReview('github-actions', 'this-head', ['review-1', 'review-2', 'review-3']),
          botReview('coderabbitai', 'this-head', ['review-4']),
        ],
      },
    );

    expect(events).toEqual([
      'Bot review: this-head coderabbitai',
      'Bot review: this-head github-actions',
      'Bot review: this-head github-actions',
    ]);
  });

  test.each(['pending', 'earlier-head'] as const)(
    'reports nothing for a bot whose review is %s',
    (state) => {
      const events = eventsBetween(
        { botReviews: [] },
        { botReviews: [botReview('github-actions', state)] },
      );

      expect(events).toEqual([]);
    },
  );

  test('reports each new comment, review and reply of others', () => {
    const events = eventsBetween(
      { activityByOthers: [{ kind: 'comment', id: 'comment-1', login: 'alice' }] },
      {
        activityByOthers: [
          { kind: 'comment', id: 'comment-1', login: 'alice' },
          { kind: 'comment', id: 'comment-2', login: 'bob' },
          { kind: 'review', id: 'review-1', login: 'carol', state: 'CHANGES_REQUESTED' },
          { kind: 'reply', id: 'reply-1', login: 'github-actions' },
        ],
      },
    );

    expect(events).toEqual([
      'Comment: bob',
      'Review: CHANGES_REQUESTED carol',
      'Reply: github-actions',
    ]);
  });

  test.each(['DIRTY', 'BEHIND'])('reports nothing while the merge state stays %s', (mergeState) => {
    expect(eventsBetween({ mergeState }, { mergeState })).toEqual([]);
  });

  test.each(['BLOCKED', 'UNSTABLE', 'UNKNOWN', 'HAS_HOOKS'])(
    'reports nothing when the merge state becomes %s',
    (mergeState) => {
      expect(eventsBetween({}, { mergeState })).toEqual([]);
    },
  );

  test('reports nothing when the merge state becomes clean again', () => {
    expect(eventsBetween({ mergeState: 'DIRTY' }, {})).toEqual([]);
  });

  test.each(['merged', 'closed'] as const)('reports that the pull request %s', (state) => {
    expect(eventsBetween({}, { state })).toEqual([`State: ${state}`]);
  });

  test.each([
    { name: 'it stays merged', before: 'merged', after: 'merged' },
    { name: 'it stays closed', before: 'closed', after: 'closed' },
    { name: 'it opens again', before: 'closed', after: 'open' },
  ] as const)('reports nothing about the state when $name', ({ before, after }) => {
    expect(eventsBetween({ state: before }, { state: after })).toEqual([]);
  });

  test('prints the events of one read in a fixed order', () => {
    const events = eventsBetween(
      { head: earlierHead },
      {
        state: 'closed',
        mergeState: 'DIRTY',
        activityByOthers: [{ kind: 'comment', id: 'comment-1', login: 'alice' }],
      },
    );

    expect(events).toEqual([
      `Head: ${head}`,
      'Check: passed Changeset required',
      'Check: passed Check',
      'Checks: finished',
      'Bot review: this-head copilot-pull-request-reviewer',
      'Comment: alice',
      'Merge state: DIRTY',
      'State: closed',
    ]);
  });

  test('reports that the base branch moved, with the number of files of the pull request that it touches', () => {
    const events = eventsBetween(
      movedBase,
      { changedFiles: ['src/cli.ts', 'README.md', 'docs/development.md'] },
      ['docs/development.md', 'package.json', 'src/cli.ts', 'src/cli.ts'],
    );

    expect(events).toEqual(['Base: moved, touches 2 files']);
  });

  test('reports a move of the base branch without a count when the files of the pull request are unknown', () => {
    const previous = takeSnapshot({ ...readyFacts, ...movedBase });
    const facts = { ...readyFacts, changedFiles: undefined };

    expect(listEvents(previous, facts, unknownBaseChanges)).toEqual(['Base: moved']);
  });

  test('reports no move of the base branch that touches no file of the pull request', () => {
    expect(eventsBetween(movedBase, {}, ['package.json', 'src/cli'])).toEqual([]);
  });

  test.each([
    { name: 'the base head stays', before: {}, after: {} },
    { name: 'the read before knew no base head', before: { baseHead: undefined }, after: {} },
    { name: 'this read knows no base head', before: {}, after: { baseHead: undefined } },
  ])('reports no move of the base branch when $name', ({ before, after }) => {
    const previous = takeSnapshot({ ...readyFacts, ...before });

    expect(listEvents(previous, { ...readyFacts, ...after }, unknownBaseChanges)).toEqual([]);
  });

  test.each(['merged', 'closed'] as const)(
    'reports no move of the base branch for a pull request that %s, as a merge moves it too',
    (state) => {
      const previous = takeSnapshot({ ...readyFacts, ...movedBase });

      expect(listEvents(previous, { ...readyFacts, state }, unknownBaseChanges)).toEqual([
        `State: ${state}`,
      ]);
    },
  );

  test('reports a move of the base branch without a count when its files are unknown', () => {
    const previous = takeSnapshot({ ...readyFacts, ...movedBase });
    const facts = { ...readyFacts, changedFiles: [], requiresUpToDateBranch: true };

    expect(listEvents(previous, facts, { outcome: 'unknown' })).toEqual(['Base: moved']);
  });

  test('prints a move of the base branch after the comments and before the merge state', () => {
    const events = eventsBetween(
      movedBase,
      {
        mergeState: 'BEHIND',
        activityByOthers: [{ kind: 'comment', id: 'comment-1', login: 'alice' }],
      },
      ['src/cli.ts'],
    );

    expect(events).toEqual([
      'Comment: alice',
      'Base: moved, touches 1 files',
      'Merge state: BEHIND',
    ]);
  });

  test('prints a check name that holds a line break on one line', () => {
    const events = eventsBetween(pendingChecks, {
      checks: [
        { name: 'Build\nState: merged', state: 'failed', isRequired: true },
        { name: 'Lint', state: 'pending', isRequired: true },
      ],
    });

    expect(events).toEqual(['Check: failed Build State: merged']);
  });
});

describe('listEvents for a move of the base branch', () => {
  test('asks for the files between the base head of the read before and the one of this read', () => {
    const previous = takeSnapshot({ ...readyFacts, ...movedBase });

    expect(findBaseMoveToCompare(previous, readyFacts)).toEqual({
      earlierHead: earlierBaseHead,
      head: baseHead,
    });
  });

  test.each([
    { name: 'the base head stays', before: {}, after: {} },
    { name: 'the read before knew no base head', before: { baseHead: undefined }, after: {} },
    { name: 'this read knows no base head', before: {}, after: { baseHead: undefined } },
    {
      name: 'the files of the pull request are unknown',
      before: movedBase,
      after: { changedFiles: undefined },
    },
    { name: 'the pull request merged', before: movedBase, after: { state: 'merged' } },
    { name: 'the pull request closed', before: movedBase, after: { state: 'closed' } },
  ] satisfies { name: string; before: Changes; after: Changes }[])(
    'asks for no files when $name',
    ({ before, after }) => {
      const previous = takeSnapshot({ ...readyFacts, ...before });

      expect(findBaseMoveToCompare(previous, { ...readyFacts, ...after })).toBeUndefined();
    },
  );
});

// The report of a read that finds `after`, when the read before it found `before`. The base
// branch changed `baseChanges` between any two of its heads.
const reportBetween = (before: Changes, after: Changes, baseChanges: string[] = []): ReadReport => {
  const previous = takeSnapshot({ ...readyFacts, ...before });

  return reportRead(
    previous,
    { ...readyFacts, ...after },
    { outcome: 'listed', files: baseChanges },
  );
};

// The report of the first read of a watcher that has no saved read.
const reportFirstRead = (changes: Changes): ReadReport => {
  const facts = { ...readyFacts, ...changes };

  return reportRead(takeStartSnapshot(facts), facts, unknownBaseChanges);
};

// The lines of such a first read, which holds no event of a pull request that is open.
const listFirstLines = (changes: Changes): string[] => reportFirstRead(changes).lines;

describe('reportRead', () => {
  const check = { name: 'Check', isRequired: true } as const;
  const lint = { name: 'Lint', isRequired: true } as const;
  const failedCheck: Changes = { checks: [{ ...check, state: 'failed' }] };

  const comment: Changes = {
    activityByOthers: [{ kind: 'comment', id: 'comment-1', login: 'alice' }],
  };

  const conflict: Changes = { mergeState: 'DIRTY' };
  const behind: Changes = { mergeState: 'BEHIND', requiresUpToDateBranch: false };
  const wantedUpdate: Changes = { mergeState: 'BEHIND', requiresUpToDateBranch: true };

  test.each(['passed', 'skipped', 'neutral'] as const)(
    'reports a required check that %s while another still runs, and no action',
    (state) => {
      const running = { name: 'Changeset required', state: 'pending', isRequired: true } as const;

      const report = reportBetween(
        { checks: [{ ...check, state: 'pending' }, running] },
        { checks: [{ ...check, state }, running] },
      );

      expect(report).toEqual({
        lines: [`Check: ${state} Check`],
        hasEvents: true,
        needsAction: false,
      });
    },
  );

  test.each([
    { mergeState: 'DIRTY', requiresUpToDateBranch: false, needsAction: true },
    { mergeState: 'BEHIND', requiresUpToDateBranch: true, needsAction: true },
    { mergeState: 'BEHIND', requiresUpToDateBranch: false, needsAction: false },
  ])(
    'reports $mergeState with needs action $needsAction when an up-to-date branch is required: $requiresUpToDateBranch',
    ({ mergeState, requiresUpToDateBranch, needsAction }) => {
      const report = reportBetween({}, { mergeState, requiresUpToDateBranch });

      expect(report).toEqual({
        lines: [`Merge state: ${mergeState}`],
        hasEvents: true,
        needsAction,
      });
    },
  );

  test.each(['merged', 'closed'] as const)(
    'lists nothing for a pull request that %s, whatever its checks and merge state',
    (state) => {
      const ended: Changes = { ...failedCheck, ...conflict, state };

      expect(reportBetween(ended, ended)).toEqual({
        lines: [],
        hasEvents: false,
        needsAction: false,
      });
    },
  );

  test.each<{
    name: string;
    before: Changes;
    after: Changes;
    baseChanges?: string[];
    lines: string[];
    hasEvents: boolean;
    needsAction: boolean;
  }>([
    {
      name: 'an event that needs no action',
      before: pendingChecks,
      after: {},
      lines: ['Check: passed Changeset required', 'Check: passed Check', 'Checks: finished'],
      hasEvents: true,
      needsAction: false,
    },
    {
      name: 'a check that failed since the read before once, as its event',
      before: { checks: [{ ...check, state: 'pending' }] },
      after: failedCheck,
      lines: ['Check: failed Check', 'Checks: finished'],
      hasEvents: true,
      needsAction: true,
    },
    {
      name: 'a failed check that lasts, though the read has no event',
      before: failedCheck,
      after: failedCheck,
      lines: ['Check: failed Check'],
      hasEvents: false,
      needsAction: true,
    },
    {
      name: 'no failed check that does not count',
      before: {},
      after: {
        checks: [...readyFacts.checks, { name: 'Lint', state: 'failed', isRequired: false }],
      },
      lines: [],
      hasEvents: false,
      needsAction: false,
    },
    {
      name: 'a failed check of each app, when one failed since the read before and one lasts',
      before: {
        checks: [
          { ...check, state: 'failed', appId: 1 },
          { ...check, state: 'pending', appId: 2 },
        ],
      },
      after: {
        checks: [
          { ...check, state: 'failed', appId: 1 },
          { ...check, state: 'failed', appId: 2 },
        ],
      },
      lines: ['Check: failed Check', 'Checks: finished', 'Check: failed Check'],
      hasEvents: true,
      needsAction: true,
    },
    {
      name: 'each of two failed checks whose names print as one line, when one failed since the read before and one lasts',
      before: {
        checks: [
          { name: 'Build\nDocs', state: 'failed', isRequired: true },
          { name: 'Build Docs', state: 'pending', isRequired: true },
        ],
      },
      after: {
        checks: [
          { name: 'Build\nDocs', state: 'failed', isRequired: true },
          { name: 'Build Docs', state: 'failed', isRequired: true },
        ],
      },
      lines: ['Check: failed Build Docs', 'Checks: finished', 'Check: failed Build Docs'],
      hasEvents: true,
      needsAction: true,
    },
    {
      name: 'a failed check of a new head once, also when it failed on the head before',
      before: { ...failedCheck, head: earlierHead, botReviews: [] },
      after: { ...failedCheck, botReviews: [] },
      lines: [`Head: ${head}`, 'Check: failed Check', 'Checks: finished'],
      hasEvents: true,
      needsAction: true,
    },
    {
      name: 'a conflict that lasts',
      before: conflict,
      after: conflict,
      lines: ['Merge state: DIRTY'],
      hasEvents: false,
      needsAction: true,
    },
    {
      name: 'a wanted update that lasts',
      before: wantedUpdate,
      after: wantedUpdate,
      lines: ['Merge state: BEHIND'],
      hasEvents: false,
      needsAction: true,
    },
    {
      name: 'an update that a rule starts to want while the branch stays behind',
      before: behind,
      after: wantedUpdate,
      lines: ['Merge state: BEHIND'],
      hasEvents: false,
      needsAction: true,
    },
    {
      name: 'nothing while a branch stays behind and no rule wants an update',
      before: behind,
      after: behind,
      lines: [],
      hasEvents: false,
      needsAction: false,
    },
    {
      name: 'a new comment as one that needs action',
      before: {},
      after: comment,
      lines: ['Comment: alice'],
      hasEvents: true,
      needsAction: true,
    },
    {
      name: 'nothing for a comment that the read before showed',
      before: comment,
      after: comment,
      lines: [],
      hasEvents: false,
      needsAction: false,
    },
    {
      name: 'the problems that last after the events: the failed checks sorted as text, then the merge state',
      before: {
        ...conflict,
        checks: [
          { ...lint, state: 'failed' },
          { ...check, state: 'failed' },
          { name: 'Docs', state: 'pending', isRequired: true },
        ],
      },
      after: {
        ...conflict,
        ...comment,
        checks: [
          { ...lint, state: 'failed' },
          { ...check, state: 'failed' },
          { name: 'Docs', state: 'passed', isRequired: true },
        ],
      },
      lines: [
        'Check: passed Docs',
        'Checks: finished',
        'Comment: alice',
        'Check: failed Check',
        'Check: failed Lint',
        'Merge state: DIRTY',
      ],
      hasEvents: true,
      needsAction: true,
    },
    {
      name: 'only the events of a pull request that merged, and no action, whatever lasts',
      before: { ...failedCheck, ...conflict },
      after: { ...failedCheck, ...conflict, ...comment, state: 'merged' },
      lines: ['Comment: alice', 'State: merged'],
      hasEvents: true,
      needsAction: false,
    },
    {
      name: 'no action for a pull request that closed, whatever failed since the read before',
      before: { checks: [{ ...check, state: 'pending' }] },
      after: { ...failedCheck, ...conflict, state: 'closed' },
      lines: ['Check: failed Check', 'Checks: finished', 'Merge state: DIRTY', 'State: closed'],
      hasEvents: true,
      needsAction: false,
    },
  ])('reports $name', ({ before, after, baseChanges, lines, hasEvents, needsAction }) => {
    expect(reportBetween(before, after, baseChanges)).toEqual({ lines, hasEvents, needsAction });
  });

  test('reports a required check that failed as one that needs action', () => {
    const report = reportBetween(pendingChecks, {
      checks: [
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Changeset required', state: 'pending', isRequired: true },
      ],
    });

    expect(report).toEqual({ lines: ['Check: failed Check'], hasEvents: true, needsAction: true });
  });

  test('reports an optional check failure event once without repeating it as a lasting problem', () => {
    const pendingFacts = {
      ...readyFacts,
      checks: [{ name: 'Mutation', state: 'pending', isRequired: false }],
    } satisfies PullRequestFacts;

    const failedFacts = {
      ...readyFacts,
      checks: [{ name: 'Mutation', state: 'failed', isRequired: false }],
    } satisfies PullRequestFacts;

    const firstReport = reportRead(takeSnapshot(pendingFacts), failedFacts, unknownBaseChanges);
    const secondReport = reportRead(takeSnapshot(failedFacts), failedFacts, unknownBaseChanges);

    expect(firstReport).toEqual({
      lines: ['Check: failed Mutation', 'Checks: finished'],
      hasEvents: true,
      needsAction: false,
    });

    expect(secondReport).toEqual({ lines: [], hasEvents: false, needsAction: false });
  });

  test('reports each new comment, review and reply of others as one that needs action', () => {
    const shown: Activity = { kind: 'comment', id: 'comment-1', login: 'alice' };

    const newEntries: Activity[] = [
      { kind: 'comment', id: 'comment-2', login: 'bob' },
      { kind: 'review', id: 'review-1', login: 'carol', state: 'CHANGES_REQUESTED' },
      { kind: 'reply', id: 'reply-1', login: 'github-actions' },
    ];

    const reports = newEntries.map((entry) =>
      reportBetween({ activityByOthers: [shown] }, { activityByOthers: [shown, entry] }),
    );

    expect(reports).toEqual([
      { lines: ['Comment: bob'], hasEvents: true, needsAction: true },
      { lines: ['Review: CHANGES_REQUESTED carol'], hasEvents: true, needsAction: true },
      { lines: ['Reply: github-actions'], hasEvents: true, needsAction: true },
    ]);
  });

  test('reports a move of the base branch as needing no action, also when a rule requires an up-to-date branch', () => {
    const report = reportBetween(movedBase, { requiresUpToDateBranch: true }, ['src/cli.ts']);

    expect(report).toEqual({
      lines: ['Base: moved, touches 1 files'],
      hasEvents: true,
      needsAction: false,
    });
  });

  test.each<{
    name: string;
    facts: Changes;
    lines: string[];
    hasEvents: boolean;
    needsAction: boolean;
  }>([
    {
      name: 'nothing for a comment that it starts with',
      facts: comment,
      lines: [],
      hasEvents: false,
      needsAction: false,
    },
    {
      name: 'that the pull request merged, and no problem',
      facts: { ...failedCheck, ...conflict, state: 'merged' },
      lines: ['State: merged'],
      hasEvents: true,
      needsAction: false,
    },
    {
      name: 'that the pull request closed, and no problem',
      facts: { ...failedCheck, ...conflict, state: 'closed' },
      lines: ['State: closed'],
      hasEvents: true,
      needsAction: false,
    },
  ])('reports $name on the first read of a watcher', ({ facts, lines, hasEvents, needsAction }) => {
    expect(reportFirstRead(facts)).toEqual({ lines, hasEvents, needsAction });
  });

  test('lists nothing for a pull request that needs no action', () => {
    expect(reportFirstRead({})).toEqual({ lines: [], hasEvents: false, needsAction: false });
  });

  test('lists each failed check that counts once, sorted as text', () => {
    const lines = listFirstLines({
      checks: [
        { name: 'Lint', state: 'failed', isRequired: true },
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Check', state: 'failed', isRequired: true },
        { name: 'Docs', state: 'pending', isRequired: true },
        { name: 'Build', state: 'passed', isRequired: true },
        { name: 'Dependency review', state: 'failed', isRequired: false },
      ],
      missingCheckNames: ['Audit'],
    });

    expect(lines).toEqual(['Check: failed Check', 'Check: failed Lint']);
  });

  test('lists a failed check of one name once for each app that reports it', () => {
    const lines = listFirstLines({
      checks: [
        { name: 'Build', state: 'failed', isRequired: true, appId: 1 },
        { name: 'Build', state: 'failed', isRequired: true, appId: 2 },
        { name: 'Build', state: 'failed', isRequired: true, appId: 2 },
        { name: 'Build', state: 'failed', isRequired: true },
        { name: 'Audit', state: 'failed', isRequired: true },
      ],
    });

    expect(lines).toEqual([
      'Check: failed Audit',
      'Check: failed Build',
      'Check: failed Build',
      'Check: failed Build',
    ]);
  });

  test('does not report an optional failure as an initial actionable problem', () => {
    const lines = listFirstLines({
      checks: [{ name: 'Lint', state: 'failed', isRequired: false }],
    });

    expect(lines).toEqual([]);
  });

  test.each([
    { mergeState: 'DIRTY', requiresUpToDateBranch: false, problems: ['Merge state: DIRTY'] },
    { mergeState: 'DIRTY', requiresUpToDateBranch: true, problems: ['Merge state: DIRTY'] },
    { mergeState: 'BEHIND', requiresUpToDateBranch: true, problems: ['Merge state: BEHIND'] },
    { mergeState: 'BEHIND', requiresUpToDateBranch: false, problems: [] },
    { mergeState: 'BLOCKED', requiresUpToDateBranch: true, problems: [] },
    { mergeState: 'UNKNOWN', requiresUpToDateBranch: true, problems: [] },
    { mergeState: 'CLEAN', requiresUpToDateBranch: true, problems: [] },
  ])(
    'lists $problems for $mergeState when an up-to-date branch is required: $requiresUpToDateBranch',
    ({ mergeState, requiresUpToDateBranch, problems }) => {
      expect(listFirstLines({ mergeState, requiresUpToDateBranch })).toEqual(problems);
    },
  );

  test('lists the failed checks before the merge state', () => {
    expect(reportFirstRead({ ...failedCheck, ...conflict })).toEqual({
      lines: ['Check: failed Check', 'Merge state: DIRTY'],
      hasEvents: false,
      needsAction: true,
    });
  });

  test('names a failed check with a line break on one line', () => {
    const lines = listFirstLines({
      checks: [{ name: 'Build\nState: merged', state: 'failed', isRequired: true }],
    });

    expect(lines).toEqual(['Check: failed Build State: merged']);
  });
});
