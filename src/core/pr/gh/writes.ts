import type { RunGh } from './process.ts';
import type { Repository } from './repository.ts';

const updateBodyMutation = `mutation($id: ID!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $id, body: $body }) { pullRequest { id } }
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
const runMutation = (mutation: string, fields: string[], runGh: RunGh): void => {
  const fieldArguments = fields.flatMap((field) => ['-f', field]);

  runGh(['api', 'graphql', ...fieldArguments, '-f', `query=${mutation}`]);
};

export const updatePullRequestBody = (pullRequestId: string, body: string, runGh: RunGh): void => {
  runMutation(updateBodyMutation, [`id=${pullRequestId}`, `body=${body}`], runGh);
};

export const replyToThread = (threadId: string, body: string, runGh: RunGh): void => {
  runMutation(replyMutation, [`id=${threadId}`, `body=${body}`], runGh);
};

export const addPullRequestComment = (pullRequestId: string, body: string, runGh: RunGh): void => {
  runMutation(commentMutation, [`id=${pullRequestId}`, `body=${body}`], runGh);
};

export const resolveThread = (threadId: string, runGh: RunGh): void => {
  runMutation(resolveMutation, [`id=${threadId}`], runGh);
};

// GitHub starts the next attempt of the run, with this job and the jobs that depend on it.
export const rerunJob = (repository: Repository, jobId: number, runGh: RunGh): void => {
  const path = `repos/${repository.owner}/${repository.name}/actions/jobs/${jobId}/rerun`;

  runGh(['api', '--method', 'POST', path]);
};
