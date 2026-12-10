import { createHash } from 'node:crypto';

import { findState } from '../../publish/publish.ts';
import type { CheckedPush, WriteState } from '../../publish/publish.ts';
import type { HeadPullRequest } from '../gh/gh.ts';
import type { PublishPlan } from './plan.ts';

export interface CreateWrite {
  kind: 'create';
  state: WriteState;
  // `owner:branch`
  head: string;
  base: string;
  title: string;
  body: string;
  isDraft: boolean;
}

export interface EditWrite {
  kind: 'edit';
  state: WriteState;
  number: number;
  id: string;
  // What the pull request holds after the edit, and which part of it the plan changes.
  title: string;
  body: string;
  isTitleChanged: boolean;
  isBodyChanged: boolean;
}

interface DraftWrite {
  kind: 'draft';
  state: WriteState;
  number: number;
  isDraft: boolean;
}

export type PublishWrite = CheckedPush | CreateWrite | EditWrite | DraftWrite;

export const digestBody = (body: string): string => createHash('sha256').update(body).digest('hex');

const planEdit = (plan: PublishPlan, live: HeadPullRequest): EditWrite[] => {
  const { pullRequest: read, title, body } = plan;
  const isTitleChanged = read?.title !== title;
  const isBodyChanged = read?.bodySha256 !== digestBody(body);

  if (!isTitleChanged && !isBodyChanged) {
    return [];
  }

  const state = findState(live.title === title && live.body === body);

  return [
    {
      kind: 'edit',
      state,
      number: live.number,
      id: live.id,
      title,
      body,
      isTitleChanged,
      isBodyChanged,
    },
  ];
};

const planDraft = (plan: PublishPlan, live: HeadPullRequest): DraftWrite[] => {
  const { pullRequest: read, draft } = plan;

  if (read?.isDraft === draft) {
    return [];
  }

  const state = findState(live.isDraft === draft);

  return [{ kind: 'draft', state, number: live.number, isDraft: draft }];
};

// The writes of the pull request itself, each only when it changes what the plan read. `live` is the
// open pull request of the branch, which a plan without one still lacks before its create.
export const planPullRequestWrites = (
  plan: PublishPlan,
  headOwner: string,
  live: HeadPullRequest | undefined,
): PublishWrite[] => {
  if (plan.pullRequest === null) {
    return [
      {
        kind: 'create',
        state: findState(live !== undefined),
        head: `${headOwner}:${plan.branch}`,
        base: plan.base,
        title: plan.title,
        body: plan.body,
        isDraft: plan.draft,
      },
    ];
  }

  return live === undefined ? [] : [...planEdit(plan, live), ...planDraft(plan, live)];
};
