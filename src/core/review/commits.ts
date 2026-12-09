import { Effect } from 'effect';

import { Git } from '../git.ts';
import type { GitCommandError } from '../git.ts';

const commitIdPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

// git exits 1 for these calls when the answer is no.
const answerNo = <Value>(effect: Effect.Effect<Value, GitCommandError, Git>) =>
  effect.pipe(
    Effect.catchIf(
      (error) => error.exitStatus === 1,
      () => Effect.undefined,
    ),
  );

// A name such as `^<commit>` verifies too, and git prints it with its `^`, so only a bare object ID
// names a commit.
export const resolveCommit = Effect.fn('resolveCommit')(function* (
  name: string,
): Effect.fn.Return<string | undefined, GitCommandError, Git> {
  const git = yield* Git;
  const revision = `${name}^{commit}`;

  const output = yield* answerNo(
    git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', revision]),
  );

  const commit = (output ?? '').trimEnd();

  return commitIdPattern.test(commit) ? commit : undefined;
});

export const isAncestor = Effect.fn('isAncestor')(function* (
  ancestor: string,
  descendant: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const git = yield* Git;
  const output = yield* answerNo(git.run(['merge-base', '--is-ancestor', ancestor, descendant]));

  return output !== undefined;
});

// The checkout holds exactly `head`, with no change and no untracked file, so a report written now
// read the code at it.
export const isCheckoutAt = Effect.fn('isCheckoutAt')(function* (
  head: string,
): Effect.fn.Return<boolean, GitCommandError, Git> {
  const checkedOut = yield* resolveCommit('HEAD');

  if (checkedOut !== head) {
    return false;
  }

  const git = yield* Git;
  const changes = yield* git.run(['status', '--porcelain', '--untracked-files=all']);

  return changes === '';
});
