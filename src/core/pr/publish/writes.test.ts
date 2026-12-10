import { describe, expect, test } from 'vitest';

import { asRead, headPullRequestOf, publishPlanOf } from '../../../../tests/publishWorld.ts';
import type { HeadPullRequest } from '../gh/gh.ts';
import type { PublishPlan } from './plan.ts';
import { planPullRequestWrites } from './writes.ts';

describe('the create of a plan without a pull request', () => {
  test.each<[string, HeadPullRequest | undefined]>([
    ['planned', undefined],
    ['already', headPullRequestOf()],
  ])('is %s by whether the branch has one', (state, live) => {
    expect(planPullRequestWrites(publishPlanOf(), 'sQVe', live)).toEqual([
      {
        kind: 'create',
        state,
        head: 'sQVe:feat/read',
        base: 'main',
        title: 'feat: read',
        body: 'Reads the thing.\n',
        isDraft: false,
      },
    ]);
  });
});

describe('the writes of a plan with a pull request', () => {
  const read = headPullRequestOf({ body: 'Old body.\n', isDraft: true });

  // A plan that wants exactly what it read, with `changes` laid over it.
  const planOf = (changes: Partial<PublishPlan> = {}) =>
    publishPlanOf({
      pullRequest: asRead(read),
      title: read.title,
      body: read.body,
      draft: read.isDraft,
      ...changes,
    });

  const edit = {
    kind: 'edit',
    number: 30,
    id: 'PR_30',
    title: read.title,
    body: read.body,
    isTitleChanged: false,
    isBodyChanged: false,
  };

  test('has none for what the pull request already holds', () => {
    expect(planPullRequestWrites(planOf(), 'sQVe', read)).toEqual([]);
  });

  test.each<[string, Partial<PublishPlan>, Record<string, unknown>]>([
    ['title', { title: 'feat: read all' }, { title: 'feat: read all', isTitleChanged: true }],
    ['body', { body: 'New body.\n' }, { body: 'New body.\n', isBodyChanged: true }],
  ])('edits a changed %s alone', (_part, changes, expected) => {
    expect(planPullRequestWrites(planOf(changes), 'sQVe', read)).toEqual([
      { ...edit, state: 'planned', ...expected },
    ]);
  });

  test.each([
    [true, false],
    [false, true],
  ])('turns a pull request whose draft is %s into draft %s', (isDraft, draft) => {
    const live = { ...read, isDraft };
    const plan = planOf({ pullRequest: asRead(live), draft });

    expect(planPullRequestWrites(plan, 'sQVe', live)).toEqual([
      { kind: 'draft', state: 'planned', number: 30, isDraft: draft },
    ]);
  });

  test('has an edit and a draft change in place once the pull request holds them', () => {
    const changes = { title: 'feat: read all', body: 'New body.\n', draft: false };
    const live = { ...read, title: changes.title, body: changes.body, isDraft: false };

    const states = planPullRequestWrites(planOf(changes), 'sQVe', live).map(({ kind, state }) => [
      kind,
      state,
    ]);

    expect(states).toEqual([
      ['edit', 'already'],
      ['draft', 'already'],
    ]);
  });

  test('has none for a pull request that is not there', () => {
    expect(planPullRequestWrites(planOf({ draft: false }), 'sQVe', undefined)).toEqual([]);
  });
});
