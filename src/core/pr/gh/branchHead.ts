import { Result, Schema } from 'effect';

import { repositoryOfGh } from './repository.ts';
import { decodeGhResponse, runAndParse } from './response.ts';
import type { GhRead, GhResponseError } from './response.ts';

const branchHeadQuery = `query($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) { target { oid } }
  }
}`;

// GitHub answers null for a branch that it does not have.
const decodeBranchHead = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        ref: Schema.NullOr(Schema.Struct({ target: Schema.Struct({ oid: Schema.String }) })),
      }),
    }),
  }),
);

const parseBranchHead = (output: string): Result.Result<string | undefined, GhResponseError> =>
  Result.map(decodeBranchHead(output), ({ data }) => data.repository.ref?.target.oid);

// The commit that a branch of the repository that gh uses is at.
export const readBranchHead = (branch: string): GhRead<string | undefined> =>
  runAndParse(
    [
      'api',
      'graphql',
      ...repositoryOfGh,
      '-f',
      `ref=refs/heads/${branch}`,
      '-f',
      `query=${branchHeadQuery}`,
    ],
    parseBranchHead,
  );
