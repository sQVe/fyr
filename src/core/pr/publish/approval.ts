import type { FileSystem } from 'effect';
import { Effect, PlatformError } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import { checkGrant } from '../../grant/grant.ts';
import { describePlatformError } from '../../platformError.ts';
import { inputError } from '../../publish/publish.ts';
import type { PublishInputError, StopProblem } from '../../publish/publish.ts';
import type { HeadPullRequest, HeadPullRequests } from '../gh/gh.ts';

export interface ApprovalRequest {
  branch: string;
  // `owner/name` of the repository that the push goes to.
  headRepository: string;
  live: HeadPullRequests;
  // The open pull request of the branch, or `undefined` before its create.
  pullRequest: HeadPullRequest | undefined;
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

  const scopeProblem = findScopeProblem(request);

  if (scopeProblem !== undefined) {
    return scopeProblem;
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
