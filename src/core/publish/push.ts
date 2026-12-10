import { Effect, Schema } from 'effect';

import { catchStatusOne, Git, GitCommandError } from '../git.ts';
import type { Gh } from '../pr/gh/gh.ts';
import { readBack } from './confirm.ts';
import { isAncestor, isTagObject, readRemoteHead, resolveCommit } from './git.ts';
import { inputError } from './json.ts';
import type { PublishInputError } from './json.ts';
import type { CallError, Writer } from './send.ts';
import { checkHeadTarget } from './targets.ts';
import type { Problem, WriteState } from './targets.ts';

// A push of one commit to one branch of a remote repository.
export interface PlannedPush {
  sha: string;
  url: string;
  branch: string;
  // The commit that the branch must still point at, or `null` when the remote must lack the branch.
  lease: string | null;
  gitArguments: string[];
}

export interface CheckedPush {
  kind: 'push';
  state: WriteState;
  push: PlannedPush;
  isForcePush: boolean;
}

type LeasedPush = Omit<PlannedPush, 'gitArguments'>;

// Pushes one commit to the branch and nothing else: no tag, and no commit of a submodule, whatever
// `push.recurseSubmodules` says. The lease makes git refuse the push when the branch no longer
// points at it. A lease on nothing makes git refuse the push when the branch exists.
export const makeLeasedPush = ({ sha, url, branch, lease }: LeasedPush): PlannedPush => {
  const ref = `refs/heads/${branch}`;

  return {
    sha,
    url,
    branch,
    lease,
    gitArguments: [
      'push',
      '--no-follow-tags',
      '--no-recurse-submodules',
      `--force-with-lease=${ref}:${lease ?? ''}`,
      url,
      `${sha}:${ref}`,
    ],
  };
};

const readUrlRules: Effect.Effect<string, GitCommandError, Git> = Effect.flatMap(
  Effect.service(Git),
  (git) =>
    catchStatusOne(
      git.run(['config', '-z', '--get-regexp', String.raw`^url\..*\.(push)?insteadof$`]),
    ).pipe(Effect.map((output) => output ?? '')),
);

const parseUrlRule = (rule: string) => {
  const split = rule.indexOf('\n');

  return split === -1
    ? { key: rule, prefix: '' }
    : { key: rule.slice(0, split), prefix: rule.slice(split + 1) };
};

// The key of each `insteadOf` or `pushInsteadOf` rule that rewrites `url`. git rewrites a URL that
// starts with the value of a rule, and an empty value starts every URL. `-z` ends each rule with a
// NUL and puts a line feed between its key and its value.
const findUrlRewrites = (url: string): Effect.Effect<string[], GitCommandError, Git> =>
  Effect.map(readUrlRules, (rules) =>
    rules
      .split('\0')
      .filter((rule) => rule !== '')
      .map(parseUrlRule)
      .filter(({ prefix }) => url.startsWith(prefix))
      .map(({ key }) => key),
  );

// git sends a push, and reads its target, at the URL that its `insteadOf` and `pushInsteadOf` rules
// make of the URL of the head repository. That URL can name another repository.
const findPushRewrite = (push: PlannedPush): Effect.Effect<Problem[], GitCommandError, Git> =>
  Effect.map(findUrlRewrites(push.url), (rules) =>
    rules.map((rule) => ({
      kind: 'refused',
      text: `git rewrites the URL ${push.url} by ${rule}, so the push could reach another repository`,
    })),
  );

// A writer stopped before its call. The push writer refuses a URL that git would rewrite, or cannot
// read the rules that rewrite it.
export class WriteNotSentError extends Schema.TaggedError<
  WriteNotSentError,
  { readonly brand: unique symbol }
>()('WriteNotSentError', {
  message: Schema.String,
  stop: Schema.Literals(['refused', 'failed-call']),
}) {}

// A push runs in the C locale, so `staleLeasePattern` can read the status that git prints.
const untranslated = { LC_ALL: 'C' };

// git prints this status when it refuses a push because its lease does not hold.
const staleLeasePattern = /\[rejected\].*\(stale info\)/u;

// Only a push runs git.
export const isRefusedLease = (error: CallError): boolean =>
  error instanceof GitCommandError && staleLeasePattern.test(error.message);

// git reports on the branch that it pushed to, so a push counts as landed only once `readHead` shows
// its commit. `headName` names what `readHead` reads. Sending a leased push again changes nothing.
export const makePushWriter = (
  push: PlannedPush,
  readHead: Effect.Effect<string | undefined, { readonly message: string }, Gh | Git>,
  headName = 'the head of the pull request',
): Writer => ({
  send: Effect.gen(function* () {
    // The rules are read again right before the push, so a rule added since the recheck counts.
    const [rewrite] = yield* findPushRewrite(push).pipe(
      Effect.mapError(
        (error) => new WriteNotSentError({ message: error.message, stop: 'failed-call' }),
      ),
    );

    if (rewrite !== undefined) {
      return yield* new WriteNotSentError({ message: rewrite.text, stop: 'refused' });
    }

    const git = yield* Git;

    return yield* Effect.asVoid(git.run(push.gitArguments, untranslated));
  }),
  confirm: readBack(
    Effect.map(readHead, (head) =>
      head === push.sha
        ? undefined
        : `${headName} is ${String(head)} after the push of ${push.sha}`,
    ),
  ),
  isUnsafeToRepeat: false,
});

// A push that creates the branch overwrites nothing.
const isFastForwardOf = Effect.fn('isFastForwardOf')(function* (
  { lease, sha }: PlannedPush,
  source: string,
): Effect.fn.Return<boolean, GitCommandError | PublishInputError, Git> {
  if (lease === null) {
    return true;
  }

  if ((yield* resolveCommit(lease)) === undefined) {
    return yield* inputError(
      `this repository lacks ${lease}, the head in ${source}; fetch it first`,
    );
  }

  return yield* isAncestor(lease, sha);
});

// git needs the commit and the lease to tell whether the push only adds commits. `source` names
// what holds the lease, and `field` the plan key that names the commit. A rewrite of the URL comes
// back as a problem beside the checked push.
export const checkPushTarget = Effect.fn('checkPushTarget')(function* (
  push: PlannedPush,
  state: WriteState,
  source: string,
  field = 'plan.push',
): Effect.fn.Return<
  { checked: CheckedPush; problems: Problem[] },
  GitCommandError | PublishInputError,
  Git
> {
  if ((yield* resolveCommit(push.sha)) !== push.sha) {
    if (yield* isTagObject(push.sha)) {
      return yield* inputError(
        `${field} names ${push.sha}, which is a tag object; name the commit itself`,
      );
    }

    return yield* inputError(`${field} names ${push.sha}, which is no commit in this repository`);
  }

  const isFastForward = yield* isFastForwardOf(push, source);
  const problems = yield* findPushRewrite(push);

  return { checked: { kind: 'push', state, push, isForcePush: !isFastForward }, problems };
});

// The state of the branch right before the push, read from the remote itself.
export const recheckPushTarget = Effect.fn('recheckPushTarget')(function* (
  push: PlannedPush,
  source: string,
): Effect.fn.Return<WriteState | Problem, GitCommandError, Git> {
  const [rewrite] = yield* findPushRewrite(push);

  if (rewrite !== undefined) {
    return rewrite;
  }

  const remoteHead = yield* readRemoteHead(push.url, push.branch);

  return checkHeadTarget(push.lease, push.sha, remoteHead, source);
});
