import { Effect } from 'effect';

import type { RunGit } from '../../git.ts';
import { runOnRunGh } from '../gh/gh.ts';
import type { PullRequestDetails, Repository, ReviewThread, RunGh } from '../gh/gh.ts';
import { makeAuthorKinds } from './authors.ts';
import type { AuthorKind } from './authors.ts';
import { isAncestor, listCommits, listTouchedPaths, resolveCommit } from './git.ts';
import { findGuardedKind } from './paths.ts';
import type { PreflightEffects } from './preflight.ts';
import type { PlannedWrites } from './writes.ts';

interface GateChecks {
  isForcePush: boolean;
  answeredThreads: ReviewThread[];
}

const refuseAuthor = (details: PullRequestDetails): string[] => {
  const { author, viewer } = details;

  if (author === viewer) {
    return [];
  }

  const name = author ?? 'a deleted account';

  return [`the pull request is by ${name}, and the signed-in account is ${viewer}`];
};

const refuseOtherWrites = (writes: PlannedWrites): string[] => {
  const refusals: string[] = [];

  if (writes.body !== undefined) {
    refusals.push('a validated plan cannot edit the body of the pull request');
  }

  if (writes.summaryComment !== undefined) {
    refusals.push('a validated plan cannot post a summary comment');
  }

  return refusals;
};

const refuseCommit = (commit: string, runGit: RunGit): string[] =>
  listTouchedPaths(commit, runGit).flatMap((path) => {
    const kind = findGuardedKind(path);

    return kind === undefined ? [] : [`the commit ${commit} touches ${path}, which is ${kind}`];
  });

// A push that rewrites history needs the owner's eyes, whatever its commits touch.
const refusePush = (writes: PlannedWrites, isForcePush: boolean, runGit: RunGit): string[] => {
  const { push, pullRequest } = writes;
  const head = pullRequest.headRefOid;

  if (push === undefined) {
    return [];
  }

  if (isForcePush) {
    return [`the push of ${push.sha} is not a fast-forward of the head ${head}`];
  }

  return listCommits(head, push.sha, runGit).flatMap((commit) => refuseCommit(commit, runGit));
};

const fixedReplyPattern = /^Fixed in `([0-9a-f]{7,40})`\.$/u;

// The only reply that needs no approval names a commit that the head holds once the plan is out.
const refuseReply = (
  reply: PlannedWrites['replies'][number],
  head: string,
  runGit: RunGit,
): string[] => {
  const threadId = reply.thread.id;
  const sha = fixedReplyPattern.exec(reply.body)?.[1];

  if (sha === undefined) {
    return [`the reply in the thread ${threadId} is not "Fixed in \`<sha>\`."`];
  }

  const commit = resolveCommit(sha, runGit);

  if (commit === undefined) {
    return [
      `the reply in the thread ${threadId} names ${sha}, which is no commit in this repository`,
    ];
  }

  if (!commit.startsWith(sha)) {
    return [
      `the reply in the thread ${threadId} names ${sha}, which is not the SHA of the resolved commit`,
    ];
  }

  if (!isAncestor(commit, head, runGit)) {
    return [`the reply in the thread ${threadId} names ${sha}, which is not on the head ${head}`];
  }

  return [];
};

const trustedKinds: ReadonlySet<AuthorKind> = new Set(['bot', 'write', 'admin']);

// A comment is text that the fix was judged from, so each commenter of an answered thread must be
// one that may push to the repository, or a bot. A kind that GitHub hides proves neither.
const refuseCommenters = (
  threads: ReviewThread[],
  repository: Repository,
  runGh: RunGh,
): string[] => {
  const findKind = makeAuthorKinds(repository);

  const comments = threads.flatMap((thread) =>
    thread.comments.map((comment) => ({ threadId: thread.id, author: comment.author })),
  );

  const readKinds = Effect.forEach(comments, (comment) =>
    Effect.map(findKind(comment.author), (kind) => ({ ...comment, kind })),
  );

  const judged = runOnRunGh(readKinds, runGh);

  const refusals = judged.flatMap(({ threadId, author, kind }) => {
    const name = author?.login ?? 'a deleted account';

    return trustedKinds.has(kind)
      ? []
      : [`the thread ${threadId} holds a comment by ${name}, whose kind is ${kind}`];
  });

  return [...new Set(refusals)];
};

const refuseResolves = (writes: PlannedWrites): string[] =>
  writes.resolves
    .filter((thread) => writes.replies.every((reply) => reply.thread.id !== thread.id))
    .map((thread) => `a validated plan resolves the thread ${thread.id} only with a reply in it`);

// Names each write of a validated plan that may not go out without the owner's approval. It reads
// the pull request as it is now, not as the document has it.
export const findRefusals = (
  writes: PlannedWrites,
  details: PullRequestDetails,
  checks: GateChecks,
  effects: PreflightEffects,
): string[] => {
  const { runGh, runGit } = effects;
  const plannedHead = writes.push?.sha ?? writes.pullRequest.headRefOid;

  return [
    ...refuseAuthor(details),
    ...refuseOtherWrites(writes),
    ...refusePush(writes, checks.isForcePush, runGit),
    ...writes.replies.flatMap((reply) => refuseReply(reply, plannedHead, runGit)),
    ...refuseCommenters(checks.answeredThreads, details.repository, runGh),
    ...refuseResolves(writes),
  ];
};
