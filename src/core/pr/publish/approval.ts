import type { FileSystem } from 'effect';
import { Effect, PlatformError } from 'effect';

import { catchStatusOne, Git, ignoreReplacements } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import { checkGrant } from '../../grant/grant.ts';
import { describePlatformError } from '../../platformError.ts';
import { inputError } from '../../publish/publish.ts';
import type { CheckedPush, PublishInputError, StopProblem } from '../../publish/publish.ts';
import type { HeadPullRequest, HeadPullRequests } from '../gh/gh.ts';

export interface ApprovalRequest {
  branch: string;
  // `owner/name` of the repository that the push goes to.
  headRepository: string;
  live: HeadPullRequests;
  // The open pull request of the branch, or `undefined` before its create.
  pullRequest: HeadPullRequest | undefined;
  // The push that is about to go out, or `undefined` for another write.
  push: CheckedPush | undefined;
}

interface DroppedCommit {
  commit: string;
  authorEmail: string;
}

const needsApproval = (text: string): StopProblem => ({ kind: 'needs-approval', text });

// A grant covers the owner's own pull requests, on a branch of the granted repository.
const findScopeProblem = ({
  headRepository,
  live,
  pullRequest,
}: ApprovalRequest): StopProblem | undefined => {
  const { nameWithOwner, viewer } = live;
  const isOtherRepository = headRepository.toLowerCase() !== nameWithOwner.toLowerCase();

  if (isOtherRepository) {
    return needsApproval(
      `the head is in ${headRepository}, and a grant covers a branch of ${nameWithOwner}`,
    );
  }

  if (pullRequest !== undefined && pullRequest.author !== viewer) {
    const author = pullRequest.author ?? 'a deleted account';

    return needsApproval(
      `#${pullRequest.number} is by ${author}, and a grant covers only the pull requests of ${viewer}`,
    );
  }

  return undefined;
};

const readUserEmail: Effect.Effect<string | undefined, GitCommandError, Git> = Effect.flatMap(
  Effect.service(Git),
  (git) =>
    catchStatusOne(git.run(['config', 'user.email'])).pipe(
      Effect.map((output) => output?.trimEnd()),
    ),
);

const readIsShallow: Effect.Effect<boolean, GitCommandError, Git> = Effect.flatMap(
  Effect.service(Git),
  (git) =>
    git
      .run(['rev-parse', '--is-shallow-repository'])
      .pipe(Effect.map((output) => output === 'true\n')),
);

const parseDroppedCommit = (line: string): DroppedCommit => {
  const split = line.indexOf('\t');

  return { commit: line.slice(0, split), authorEmail: line.slice(split + 1) };
};

// The commits that a branch loses when it moves from `from` to `to`.
const listDroppedCommits = (from: string, to: string) =>
  Effect.flatMap(Effect.service(Git), (git) =>
    git.run(['rev-list', '--no-commit-header', '--format=%H%x09%ae', from, `^${to}`]).pipe(
      Effect.map((output) =>
        output
          .split('\n')
          .filter((line) => line !== '')
          .map(parseDroppedCommit),
      ),
    ),
  ).pipe(ignoreReplacements);

const describeDroppedCommit = ({ commit, authorEmail }: DroppedCommit): string => {
  const author = authorEmail === '' ? 'an author without an email' : authorEmail;

  return `${commit} by ${author}`;
};

// A grant covers a force push only over commits that the owner wrote, as `user.email` names them.
const findAuthorProblem = Effect.fn('findAuthorProblem')(function* (
  checked: CheckedPush | undefined,
): Effect.fn.Return<StopProblem | undefined, GitCommandError, Git> {
  const lease = checked?.push.lease ?? null;
  const isForcePush = checked?.isForcePush === true;

  if (!isForcePush || lease === null) {
    return undefined;
  }

  if (yield* readIsShallow) {
    return needsApproval(
      'the clone is shallow, so it can hide commits by other authors that the force push drops',
    );
  }

  const email = yield* readUserEmail;

  if (email === undefined || email === '') {
    return needsApproval(
      'git config user.email is unset or empty, so no commit that the force push drops is known to be yours',
    );
  }

  const dropped = yield* listDroppedCommits(lease, checked.push.sha);
  const others = dropped.filter(({ authorEmail }) => authorEmail !== email);

  if (others.length === 0) {
    return undefined;
  }

  const list = others.map(describeDroppedCommit).join(', ');

  return needsApproval(
    `the force push drops ${list}, and a grant covers a force push only over commits by ${email}`,
  );
});

// What keeps a write from going out under the grant that `token` names, if anything. A publish
// without a token goes out under no grant.
export const findApproval = Effect.fn('findApproval')(function* (
  token: string | undefined,
  request: ApprovalRequest,
): Effect.fn.Return<
  StopProblem | undefined,
  GitCommandError | PublishInputError,
  Git | FileSystem.FileSystem
> {
  if (token === undefined) {
    return undefined;
  }

  const requestProblem = findScopeProblem(request) ?? (yield* findAuthorProblem(request.push));

  if (requestProblem !== undefined) {
    return requestProblem;
  }

  const { branch, live } = request;
  const grant = { kind: 'full-stop', branch, repository: live.nameWithOwner, token } as const;

  return yield* checkGrant(grant).pipe(
    Effect.as(undefined),
    Effect.catchTags({
      GrantCheckError: (error) => Effect.succeed(needsApproval(error.message)),
      GrantFileError: (error) => Effect.fail(inputError(error.message)),
    }),
    Effect.mapError((error) =>
      PlatformError.isPlatformError(error) ? inputError(describePlatformError(error)) : error,
    ),
  );
});
