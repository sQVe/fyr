import { sha256Of } from '../../digest.ts';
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

export interface DraftWrite {
  kind: 'draft';
  state: WriteState;
  number: number;
  isDraft: boolean;
}

export type PublishWrite = CheckedPush | CreateWrite | EditWrite | DraftWrite;

type SentParts = Pick<EditWrite, 'isTitleChanged' | 'isBodyChanged'>;

// An edit sends only its changed parts, so only they tell whether it landed.
export const holdsEdit = (
  edit: SentParts & Pick<EditWrite, 'title' | 'body'>,
  live: HeadPullRequest,
): boolean => {
  const isTitleHeld = !edit.isTitleChanged || live.title === edit.title;
  const isBodyHeld = !edit.isBodyChanged || live.body === edit.body;

  return isTitleHeld && isBodyHeld;
};

// Whether each part that an edit sends still holds what the plan read.
export const holdsReadParts = (
  plan: PublishPlan,
  edit: SentParts,
  live: HeadPullRequest,
): boolean => {
  const { pullRequest: read } = plan;
  const isTitleRead = !edit.isTitleChanged || live.title === read?.title;
  const isBodyRead = !edit.isBodyChanged || sha256Of(live.body) === read?.bodySha256;

  return isTitleRead && isBodyRead;
};

const planEdit = (plan: PublishPlan, live: HeadPullRequest): EditWrite[] => {
  const { pullRequest: read, title, body } = plan;
  const isTitleChanged = read?.title !== title;
  const isBodyChanged = read?.bodySha256 !== sha256Of(body);

  if (!isTitleChanged && !isBodyChanged) {
    return [];
  }

  const edit = { title, body, isTitleChanged, isBodyChanged };
  const state = findState(holdsEdit(edit, live));

  return [{ kind: 'edit', state, number: live.number, id: live.id, ...edit }];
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
