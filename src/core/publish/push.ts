import { Duration, Effect, Result, Schema } from 'effect';

import { catchStatusOne, Git, GitCommandError } from '../git.ts';
import type { Gh } from '../pr/gh/gh.ts';
import { isAncestor, isTagObject, readRemoteHead, resolveCommit } from './git.ts';
import { inputError } from './json.ts';
import type { PublishInputError } from './json.ts';
import type { CallError, Writer } from './send.ts';
import { checkHeadTarget, readThatDied } from './targets.ts';
import type { Problem, WriteState } from './targets.ts';

// A push of one commit to one branch of a remote repository.
export interface PlannedPush {
  sha: string;
  url: string;
  branch: string;
  // The commit that the branch must still point at.
  lease: string;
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
// points at it.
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
      `--force-with-lease=${ref}:${lease}`,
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

// The push writer stopped before it ran `git push`: it refused a URL that git would rewrite, or it
// could not read the rules that rewrite it.
export class PushNotSentError extends Schema.TaggedError<
  PushNotSentError,
  { readonly brand: unique symbol }
>()('PushNotSentError', {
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

// GitHub moves the head of the pull request a moment after a push, and at times only seconds later.
// The pauses before each read of that head add up to 15 seconds.
const pushConfirmReads = 4;

const pushConfirmPauses = Array.from({ length: pushConfirmReads }, (_, index) =>
  Duration.seconds(2 ** index),
);

// git reports on the branch that it pushed to, so a push counts as landed only once the pull request
// shows its commit. A read that fails or dies is read again after the next pause, because a rate
// limit or a lost answer can pass. It returns the reason that the push is unknown, if any.
const confirmPush = Effect.fn('confirmPush')(function* <Services>(
  sha: string,
  readHead: Effect.Effect<string, { readonly message: string }, Services>,
): Effect.fn.Return<string | undefined, never, Services> {
  let reason = '';

  for (const pause of pushConfirmPauses) {
    yield* Effect.sleep(pause);

    const read = yield* Effect.result(readHead).pipe(Effect.catchDefect(readThatDied));

    if (Result.isFailure(read)) {
      reason = read.failure.message;
    } else if (read.success === sha) {
      return undefined;
    } else {
      reason = `the head of the pull request is ${read.success} after the push of ${sha}`;
    }
  }

  return reason;
});

// `readHead` reads the head of the pull request. Sending a leased push again changes nothing.
export const makePushWriter = (
  push: PlannedPush,
  readHead: Effect.Effect<string, { readonly message: string }, Gh>,
): Writer => ({
  send: Effect.gen(function* () {
    // The rules are read again right before the push, so a rule added since the recheck counts.
    const [rewrite] = yield* findPushRewrite(push).pipe(
      Effect.mapError(
        (error) => new PushNotSentError({ message: error.message, stop: 'failed-call' }),
      ),
    );

    if (rewrite !== undefined) {
      return yield* new PushNotSentError({ message: rewrite.text, stop: 'refused' });
    }

    const git = yield* Git;

    return yield* Effect.asVoid(git.run(push.gitArguments, untranslated));
  }),
  confirm: confirmPush(push.sha, readHead),
  isUnsafeToRepeat: false,
});

// git needs the commit and the lease to tell whether the push only adds commits. `source` names
// what holds the lease. A rewrite of the URL comes back as a problem beside the checked push.
export const checkPushTarget = Effect.fn('checkPushTarget')(function* (
  push: PlannedPush,
  state: WriteState,
  source: string,
): Effect.fn.Return<
  { checked: CheckedPush; problems: Problem[] },
  GitCommandError | PublishInputError,
  Git
> {
  if ((yield* resolveCommit(push.sha)) !== push.sha) {
    if (yield* isTagObject(push.sha)) {
      return yield* inputError(
        `plan.push names ${push.sha}, which is a tag object; name the commit itself`,
      );
    }

    return yield* inputError(`plan.push names ${push.sha}, which is no commit in this repository`);
  }

  if ((yield* resolveCommit(push.lease)) === undefined) {
    return yield* inputError(
      `this repository lacks ${push.lease}, the head in ${source}; fetch it first`,
    );
  }

  const isFastForward = yield* isAncestor(push.lease, push.sha);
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
