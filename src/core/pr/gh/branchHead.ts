import { Result, Schema } from 'effect';

import { nameRepository } from './repository.ts';
import type { Repository } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

const branchHeadQuery = `query($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) { target { oid } }
  }
}`;

// A full SHA-1 or SHA-256 commit ID. A shorter text could name another commit of the repository.
const commitId = Schema.String.check(
  Schema.makeFilter((oid: string) =>
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(oid) ? undefined : 'is not a full commit ID',
  ),
);

// GitHub answers null for a branch that it does not have.
const decodeBranchHead = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        ref: Schema.NullOr(Schema.Struct({ target: Schema.Struct({ oid: commitId }) })),
      }),
    }),
  }),
);

const parseBranchHead = (output: string): Result.Result<string | undefined, GhResponseError> =>
  Result.map(decodeBranchHead(output), ({ data }) => data.repository.ref?.target.oid);

// The commit that a branch of `repository` on the GitHub `host` is at. Without `--hostname`, gh picks
// its host again for every call.
export const readBranchHead = (
  host: string,
  repository: Repository,
  branch: string,
): GhRead<string | undefined> =>
  runAndParse(
    [
      'api',
      'graphql',
      '--hostname',
      host,
      ...nameRepository(repository),
      '-f',
      `ref=refs/heads/${branch}`,
      '-f',
      `query=${branchHeadQuery}`,
    ],
    parseBranchHead,
  );
