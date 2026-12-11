import { describe, expect, test } from 'vitest';

import { asRead, headPullRequestOf, publishPlanOf } from '../../../../tests/publishWorld.ts';
import type { HeadPullRequest } from '../gh/gh.ts';
import { judgePullRequest } from './judge.ts';

const head = 'sQVe/fyr:feat/read';

const drifted = (...texts: string[]) => texts.map((text) => ({ kind: 'drift', text }));

describe('the pull request that a plan has not read', () => {
  test('stays absent when the branch has none', () => {
    expect(judgePullRequest(publishPlanOf(), [], head)).toEqual({
      pullRequest: undefined,
      problems: [],
    });
  });

  test('is the create of the plan when it holds every wanted value', () => {
    const opened = headPullRequestOf();

    expect(judgePullRequest(publishPlanOf(), [opened], head)).toEqual({
      pullRequest: opened,
      problems: [],
    });
  });

  test.each<[string, HeadPullRequest[]]>([
    ['another title', [headPullRequestOf({ title: 'feat: theirs' })]],
    ['another body', [headPullRequestOf({ body: 'Theirs.\n' })]],
    ['another draft status', [headPullRequestOf({ isDraft: true })]],
    ['another base', [headPullRequestOf({ baseRefName: 'next' })]],
    ['a second one beside it', [headPullRequestOf(), headPullRequestOf({ number: 31 })]],
  ])('drifts when it opened since the read with %s', (_name, opened) => {
    expect(judgePullRequest(publishPlanOf(), opened, head)).toEqual({
      pullRequest: undefined,
      problems: drifted('#30 opened for sQVe/fyr:feat/read since the read'),
    });
  });
});

describe('the pull request that a plan has read', () => {
  const read = headPullRequestOf({ body: 'Old body.\n', isDraft: true });

  // The plan changes the title, the body and the draft status of what it read.
  const plan = publishPlanOf({ pullRequest: asRead(read), title: 'feat: read all' });

  test.each<[string, Partial<HeadPullRequest>]>([
    ['was read', {}],
    ['the plan wants', { title: 'feat: read all', body: 'Reads the thing.\n', isDraft: false }],
  ])('stands while each part holds what %s', (_name, changes) => {
    const live = { ...read, ...changes };

    expect(judgePullRequest(plan, [live], head)).toEqual({ pullRequest: live, problems: [] });
  });

  test.each<[string, Partial<HeadPullRequest>]>([
    ['title', { title: 'feat: theirs' }],
    ['body', { body: 'Their body.' }],
  ])('drifts when its %s changed', (part, changes) => {
    const { problems } = judgePullRequest(plan, [{ ...read, ...changes }], head);

    expect(problems).toEqual(drifted(`the ${part} of #30 changed since the read`));
  });

  test('drifts when a draft status that the plan leaves alone changed', () => {
    const unchanged = publishPlanOf({ pullRequest: asRead(read), draft: true });
    const { problems } = judgePullRequest(unchanged, [{ ...read, isDraft: false }], head);

    expect(problems).toEqual(drifted('the draft status of #30 changed since the read'));
  });

  test('drifts when it is no longer open', () => {
    expect(judgePullRequest(plan, [], head)).toEqual({
      pullRequest: undefined,
      problems: drifted('#30 is no longer an open pull request of sQVe/fyr:feat/read'),
    });
  });
});
