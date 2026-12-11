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

// At least one part is there, and a part that is left out keeps its value on GitHub. `bodyPath`
// names a file that holds the body, because a long body does not fit in one argument.
type PullRequestText = { title: string; bodyPath?: string } | { title?: never; bodyPath: string };

const updateBodyMutation = `mutation($id: ID!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $id, body: $body }) { pullRequest { id } }
}`;

const updateTitleMutation = `mutation($id: ID!, $title: String!) {
  updatePullRequest(input: { pullRequestId: $id, title: $title }) { pullRequest { id } }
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

// `-f` sends each value as text, so a body that starts with `@` is never read as a file name. `-F`
// reads each of `fileFields` from the file after its `@`.
const runMutation = (mutation: string, fields: string[], fileFields: string[] = []): GhWrite => {
  const textArguments = fields.flatMap((field) => ['-f', field]);
  const fileArguments = fileFields.flatMap((field) => ['-F', field]);
  const fieldArguments = [...textArguments, ...fileArguments];

  return Effect.asVoid(
    runGhCommand(['api', 'graphql', ...fieldArguments, '-f', `query=${mutation}`]),
  );
};

export const updatePullRequestBody = (pullRequestId: string, body: string): GhWrite =>
  runMutation(updateBodyMutation, [`id=${pullRequestId}`, `body=${body}`]);

export const updatePullRequestText = (pullRequestId: string, text: PullRequestText): GhWrite => {
  const id = `id=${pullRequestId}`;

  if (text.title === undefined) {
    return runMutation(updateBodyMutation, [id], [`body=@${text.bodyPath}`]);
  }

  const title = `title=${text.title}`;

  return text.bodyPath === undefined
    ? runMutation(updateTitleMutation, [id, title])
    : runMutation(updateTextMutation, [id, title], [`body=@${text.bodyPath}`]);
};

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

// GitHub allows one open pull request per head and base. `gh pr create` looks for that pull request
// before it sends the create, so this refusal says that the call created nothing. gh names the head
// with or without its owner.
export const isRefusedAsExisting = (
  { message }: GhCommandError,
  { head, base }: Pick<NewPullRequest, 'head' | 'base'>,
): boolean => {
  const branch = head.slice(head.indexOf(':') + 1);
  const quotedBase = JSON.stringify(base);

  return [head, branch].some((name) =>
    message.startsWith(
      `a pull request for branch ${JSON.stringify(name)} into branch ${quotedBase} already exists:`,
    ),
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
