import { Effect, Schema } from 'effect';

import { Git } from '../../git.ts';
import type { GitCommandError } from '../../git.ts';
import {
  absolutePath,
  argumentText,
  decodeVersionedJson,
  digestOfField,
  fullCommit,
  inputError,
} from '../../publish/publish.ts';
import type { PublishInputError } from '../../publish/publish.ts';

const planVersion = 1;

// git takes a name that starts with `-` as an option.
const branchName = argumentText.check(
  Schema.makeFilter((name: string) => {
    if (name.trim() === '') {
      return 'is blank';
    }

    return name.startsWith('-') ? 'starts with -' : undefined;
  }),
);

// GitHub trims a title, and the read back would not find the planned one.
const title = argumentText.check(
  Schema.makeFilter((text: string) => {
    if (text.trim() === '') {
      return 'is blank';
    }

    const isOneTrimmedLine = text === text.trim() && !/[\r\n]/u.test(text);

    return isOneTrimmedLine ? undefined : 'is not one line without spaces at its ends';
  }),
);

const pullRequestNumber = Schema.Int.check(
  Schema.makeFilter((number: number) => (number > 0 ? undefined : 'is not above 0')),
);

// `owner/name`, as `gh repo view --json nameWithOwner` prints it.
const repositoryName = Schema.String.check(
  Schema.makeFilter((name: string) =>
    /^[^/\s]+\/[^/\s]+$/u.test(name) ? undefined : 'is not owner/name',
  ),
);

const readPullRequestSchema = Schema.Struct({
  number: pullRequestNumber,
  title: Schema.String,
  bodySha256: digestOfField('plan.pullRequest.bodySha256'),
  isDraft: Schema.Boolean,
});

const planSchema = Schema.Struct({
  version: Schema.Literal(planVersion),
  repository: repositoryName,
  parent: Schema.Struct({
    path: absolutePath,
    sha256: digestOfField('plan.parent.sha256'),
  }),
  branch: branchName,
  base: branchName,
  head: fullCommit,
  lease: Schema.NullOr(fullCommit),
  pullRequest: Schema.NullOr(readPullRequestSchema),
  title,
  body: argumentText,
  draft: Schema.Boolean,
});

// `lease` is the commit that the remote branch was at when read, and `pullRequest` what was read
// about the open pull request. Each is `null` when there was none.
export type PublishPlan = typeof planSchema.Type;

export const parsePlan: (value: unknown) => PublishPlan = decodeVersionedJson({
  schema: planSchema,
  version: planVersion,
  root: 'plan',
  fix: `write the plan again with version ${planVersion}, and run fyr pr publish <plan> --dry-run again`,
});

// git exits 128 for a name that no branch can have.
const refusedNameStatus = 128;

const checkBranchName = Effect.fn('checkBranchName')(function* (
  field: string,
  name: string,
): Effect.fn.Return<string, GitCommandError | PublishInputError, Git> {
  const git = yield* Git;

  const output = yield* git.run(['check-ref-format', '--branch', name]).pipe(
    Effect.catchIf(
      (error) => error.exitStatus === refusedNameStatus,
      () => Effect.undefined,
    ),
  );

  // git prints the name that it checked, and expands a name such as `@{-1}` to another branch.
  if (output !== `${name}\n`) {
    return yield* inputError(`${field} is no branch name that git accepts`);
  }

  return name;
});

// git has the rules of a branch name, so it judges the names that the schema cannot.
export const checkBranchNames = (
  plan: PublishPlan,
): Effect.Effect<void, GitCommandError | PublishInputError, Git> =>
  Effect.andThen(
    checkBranchName('plan.branch', plan.branch),
    checkBranchName('plan.base', plan.base),
  );
