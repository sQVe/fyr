import type { Baseline, BaselineCheck, BaselineComment, BaselineThread } from './baseline.ts';
import type { PublishMode, PublishPlan } from './plan.ts';

// A push of one commit to the head branch of the pull request, in the head repository.
export interface PlannedPush {
  sha: string;
  url: string;
  branch: string;
  gitArguments: string[];
}

// The top-level comments and review summaries of the document, which the summary comment answers.
export interface SummarySources {
  comments: BaselineComment[];
  reviews: BaselineComment[];
}

// The writes of a plan, each with the target that the document holds for it.
export interface PlannedWrites {
  mode: PublishMode;
  pullRequest: Baseline['pullRequest'];
  push: PlannedPush | undefined;
  body: string | undefined;
  reruns: BaselineCheck[];
  replies: { thread: BaselineThread; body: string }[];
  summaryComment: { body: string; sources: SummarySources } | undefined;
  resolves: BaselineThread[];
}

type PullRequest = Baseline['pullRequest'];

// Pushes one commit to the head branch and nothing else: no tag, and no commit of a submodule,
// whatever `push.recurseSubmodules` says. The lease makes git refuse the push when the branch no
// longer points at the head of the document.
const planPush = (plan: PublishPlan, pullRequest: PullRequest): PlannedWrites['push'] => {
  const { headRefName, headRefOid, headRepositoryUrl } = pullRequest;
  const { push } = plan;

  if (push === undefined) {
    return undefined;
  }

  if (headRepositoryUrl === null) {
    throw new Error('plan.push cannot go out, because the document names no head repository');
  }

  if (push === headRefOid) {
    throw new Error(`plan.push is ${push}, which is the head in the document already`);
  }

  const branch = `refs/heads/${headRefName}`;

  return {
    sha: push,
    url: headRepositoryUrl,
    branch: headRefName,
    gitArguments: [
      'push',
      '--no-follow-tags',
      '--no-recurse-submodules',
      `--force-with-lease=${branch}:${headRefOid}`,
      headRepositoryUrl,
      `${push}:${branch}`,
    ],
  };
};

const planRerun = (
  rerun: PublishPlan['reruns'][number],
  index: number,
  baseline: Baseline,
): BaselineCheck => {
  const { runId, jobId } = rerun;
  const { headRefOid } = baseline.pullRequest;
  const check = baseline.checks.find((known) => known.runId === runId && known.jobId === jobId);

  if (check === undefined) {
    throw new Error(
      `plan.reruns[${index}] names the run ${runId} and the job ${jobId}, ` +
        'which is no failing GitHub Actions check in the document',
    );
  }

  if (check.headSha !== headRefOid) {
    throw new Error(
      `plan.reruns[${index}] names a job that ran for ${check.headSha}, ` +
        `and the head in the document is ${headRefOid}`,
    );
  }

  return check;
};

// A rerun is for the head that was judged, and a push replaces that head.
const planReruns = (plan: PublishPlan, baseline: Baseline): BaselineCheck[] => {
  const pushesAndReruns = plan.push !== undefined && plan.reruns.length > 0;

  if (pushesAndReruns) {
    throw new Error(
      'plan.reruns cannot go with plan.push, because the push replaces the head that the jobs ran for',
    );
  }

  return plan.reruns.map((rerun, index) => planRerun(rerun, index, baseline));
};

const findThread = (id: string, baseline: Baseline, problem: string): BaselineThread => {
  const thread = baseline.threads.find((known) => known.id === id);

  if (thread === undefined) {
    throw new Error(`${problem} the thread ${id}, which the document does not hold`);
  }

  return thread;
};

// Pairs each write of a plan with its target, and refuses a plan that its document cannot carry.
export const planWrites = (plan: PublishPlan, baseline: Baseline): PlannedWrites => {
  const { summaryComment } = plan;
  const sources = { comments: baseline.comments, reviews: baseline.reviews };

  return {
    mode: plan.mode,
    pullRequest: baseline.pullRequest,
    push: planPush(plan, baseline.pullRequest),
    body: plan.body,
    reruns: planReruns(plan, baseline),
    replies: plan.replies.map((reply, index) => ({
      thread: findThread(reply.threadId, baseline, `plan.replies[${index}] answers`),
      body: reply.body,
    })),
    summaryComment: summaryComment === undefined ? undefined : { body: summaryComment, sources },
    resolves: plan.resolves.map((id, index) =>
      findThread(id, baseline, `plan.resolves[${index}] names`),
    ),
  };
};
