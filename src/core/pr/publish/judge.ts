import { sha256Of } from '../../digest.ts';
import { drift } from '../../publish/publish.ts';
import type { Drift } from '../../publish/publish.ts';
import type { HeadPullRequest, HeadPullRequests } from '../gh/gh.ts';
import type { PublishPlan } from './plan.ts';

export interface Judged {
  // The open pull request of the branch, when there is one.
  pullRequest: HeadPullRequest | undefined;
  problems: Drift[];
}

type ReadPullRequest = NonNullable<PublishPlan['pullRequest']>;

// gh picks its repository again for every call, so what a read shows may be of another repository
// than the plan was written for, as after `gh repo set-default`. GitHub ignores case in a name.
export const findRepositoryProblem = (
  plan: PublishPlan,
  { nameWithOwner }: HeadPullRequests,
): Drift | undefined => {
  if (nameWithOwner.toLowerCase() === plan.repository.toLowerCase()) {
    return undefined;
  }

  return drift(`gh uses the repository ${nameWithOwner}, and the plan has ${plan.repository}`);
};

export const holdsText = (plan: PublishPlan, live: HeadPullRequest): boolean =>
  live.title === plan.title && live.body === plan.body;

export const holdsRead = (plan: PublishPlan, live: HeadPullRequest): boolean =>
  live.title === plan.pullRequest?.title && sha256Of(live.body) === plan.pullRequest.bodySha256;

// What the create of the plan leaves.
export const holdsWanted = (plan: PublishPlan, live: HeadPullRequest): boolean =>
  holdsText(plan, live) && live.isDraft === plan.draft && live.baseRefName === plan.base;

// Each part holds what was read, or what the plan wants, which a write of this plan leaves.
const findChanges = (plan: PublishPlan, read: ReadPullRequest, live: HeadPullRequest): Drift[] => {
  const isTitleKnown = live.title === read.title || live.title === plan.title;
  const isBodyKnown = live.body === plan.body || sha256Of(live.body) === read.bodySha256;
  const isDraftKnown = live.isDraft === read.isDraft || live.isDraft === plan.draft;

  const parts = [
    ...(isTitleKnown ? [] : ['title']),
    ...(isBodyKnown ? [] : ['body']),
    ...(isDraftKnown ? [] : ['draft status']),
  ];

  return parts.map((part) => drift(`the ${part} of #${live.number} changed since the read`));
};

// A pull request that opened since the read stands only when it holds every wanted value, as it does
// after the create of this plan.
const judgeUnread = (plan: PublishPlan, live: HeadPullRequest[], head: string): Judged => {
  const [first, other] = live;
  const isOurs = first !== undefined && other === undefined && holdsWanted(plan, first);

  if (first === undefined || isOurs) {
    return { pullRequest: first, problems: [] };
  }

  const problem = drift(`#${first.number} opened for ${head} since the read`);

  return { pullRequest: undefined, problems: [problem] };
};

// `live` is each open pull request of the branch, and `head` its `owner/name:branch`.
export const judgePullRequest = (
  plan: PublishPlan,
  live: HeadPullRequest[],
  head: string,
): Judged => {
  const { pullRequest: read } = plan;

  if (read === null) {
    return judgeUnread(plan, live, head);
  }

  const pullRequest = live.find(({ number }) => number === read.number);

  if (pullRequest === undefined) {
    const problem = drift(`#${read.number} is no longer an open pull request of ${head}`);

    return { pullRequest, problems: [problem] };
  }

  return { pullRequest, problems: findChanges(plan, read, pullRequest) };
};
