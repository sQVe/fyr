import type { RunGit } from '../../git.ts';
import type { RunGh } from '../gh/gh.ts';
import { makeAuthorKinds } from './feedbackAuthors.ts';
import type { AuthorKind } from './feedbackAuthors.ts';
import { isAncestor, listCommits, listTouchedPaths, resolveCommit } from './feedbackGit.ts';
import type { LivePullRequest } from './feedbackLive.ts';
import { findGuardedKind } from './feedbackPaths.ts';
import type { PlannedWrites } from './feedbackWrites.ts';

export interface GateEffects {
  runGh: RunGh;
  runGit: RunGit;
}

const refuseAuthor = (live: LivePullRequest): string[] => {
  const { author, viewer } = live.details;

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

  if (!isAncestor(commit, head, runGit)) {
    return [`the reply in the thread ${threadId} names ${sha}, which is not on the head ${head}`];
  }

  return [];
};

const trustedKinds: ReadonlySet<AuthorKind> = new Set(['bot', 'write', 'admin']);

// A comment is text that the fix was judged from, so each commenter of an answered thread must be
// one that may push to the repository, or a bot. A kind that GitHub hides proves neither.
const refuseCommenters = (writes: PlannedWrites, live: LivePullRequest, runGh: RunGh): string[] => {
  const findKind = makeAuthorKinds(live.details.repository, runGh);

  const refusals = writes.replies.flatMap(({ thread }) => {
    const liveThread = live.threads.find((candidate) => candidate.id === thread.id);
    const comments = liveThread?.comments ?? [];

    return comments.flatMap((comment) => {
      const kind = findKind(comment.author);
      const name = comment.author?.login ?? 'a deleted account';

      return trustedKinds.has(kind)
        ? []
        : [`the thread ${thread.id} holds a comment by ${name}, whose kind is ${kind}`];
    });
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
  live: LivePullRequest,
  isForcePush: boolean,
  effects: GateEffects,
): string[] => {
  const { runGh, runGit } = effects;
  const plannedHead = writes.push?.sha ?? writes.pullRequest.headRefOid;

  return [
    ...refuseAuthor(live),
    ...refuseOtherWrites(writes),
    ...refusePush(writes, isForcePush, runGit),
    ...writes.replies.flatMap((reply) => refuseReply(reply, plannedHead, runGit)),
    ...refuseCommenters(writes, live, runGh),
    ...refuseResolves(writes),
  ];
};
