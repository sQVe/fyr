import { Effect } from 'effect';

import { runGhCommand } from './process.ts';
import type { Gh, GhCommandError } from './process.ts';
import type { Repository } from './repository.ts';

type GhWrite = Effect.Effect<void, GhCommandError, Gh>;

export interface NewPullRequest {
  // The URL of the repository of the pull request.
  repositoryUrl: string;
  title: string;
  base: string;
  // `owner:branch` of the head.
  head: string;
  bodyPath: string;
  isDraft: boolean;
}

const updateBodyMutation = `mutation($id: ID!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $id, body: $body }) { pullRequest { id } }
}`;

const updateTextMutation = `mutation($id: ID!, $title: String!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $id, title: $title, body: $body }) { pullRequest { id } }
}`;

const replyMutation = `mutation($id: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) {
    comment { id }
  }
}`;

const commentMutation = `mutation($id: ID!, $body: String!) {
  addComment(input: { subjectId: $id, body: $body }) { commentEdge { node { id } } }
}`;

const resolveMutation = `mutation($id: ID!) {
  resolveReviewThread(input: { threadId: $id }) { thread { id } }
}`;

// `-f` sends each value as text, so a body that starts with `@` is never read as a file name.
const runMutation = (mutation: string, fields: string[]): GhWrite => {
  const fieldArguments = fields.flatMap((field) => ['-f', field]);

  return Effect.asVoid(
    runGhCommand(['api', 'graphql', ...fieldArguments, '-f', `query=${mutation}`]),
  );
};

export const updatePullRequestBody = (pullRequestId: string, body: string): GhWrite =>
  runMutation(updateBodyMutation, [`id=${pullRequestId}`, `body=${body}`]);

export const updatePullRequestText = (
  pullRequestId: string,
  title: string,
  body: string,
): GhWrite =>
  runMutation(updateTextMutation, [`id=${pullRequestId}`, `title=${title}`, `body=${body}`]);

export const createPullRequest = (pullRequest: NewPullRequest): GhWrite => {
  const { repositoryUrl, title, base, head, bodyPath, isDraft } = pullRequest;
  const draftArguments = isDraft ? ['--draft'] : [];

  return Effect.asVoid(
    runGhCommand([
      'pr',
      'create',
      '--repo',
      repositoryUrl,
      '--title',
      title,
      '--base',
      base,
      '--head',
      head,
      '--body-file',
      bodyPath,
      ...draftArguments,
    ]),
  );
};

export const setPullRequestDraft = (
  repositoryUrl: string,
  number: number,
  isDraft: boolean,
): GhWrite => {
  const undoArguments = isDraft ? ['--undo'] : [];

  return Effect.asVoid(
    runGhCommand(['pr', 'ready', String(number), '--repo', repositoryUrl, ...undoArguments]),
  );
};

export const replyToThread = (threadId: string, body: string): GhWrite =>
  runMutation(replyMutation, [`id=${threadId}`, `body=${body}`]);

export const addPullRequestComment = (pullRequestId: string, body: string): GhWrite =>
  runMutation(commentMutation, [`id=${pullRequestId}`, `body=${body}`]);

export const resolveThread = (threadId: string): GhWrite =>
  runMutation(resolveMutation, [`id=${threadId}`]);

// GitHub starts the next attempt of the run, with this job and the jobs that depend on it.
export const rerunJob = (repository: Repository, jobId: number): GhWrite => {
  const path = `repos/${repository.owner}/${repository.name}/actions/jobs/${jobId}/rerun`;

  return Effect.asVoid(runGhCommand(['api', '--method', 'POST', path]));
};
