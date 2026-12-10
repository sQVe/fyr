import { GitCommandError } from '../src/core/git.ts';
import type { RunGit } from '../src/core/git.ts';
import { GhCommandError } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import { makeFeedbackGh } from './feedbackGh.ts';
import type { FeedbackGitHub } from './feedbackGh.ts';
import { isReadCall } from './feedbackPublish.ts';
import { account, runJob } from './feedbackResponse.ts';

type JsonRecord = Record<string, unknown>;

// How one write call fails. `refused` and `lost` leave GitHub as it was. `lostAfter` applies the
// write and loses the answer. `late` loses the answer and holds the write back until `applyLate`.
export type FailureKind = 'refused' | 'lost' | 'lostAfter' | 'late';

interface Failure {
  // The index of the failing write call among every write call to this GitHub.
  at: number;
  kind: FailureKind;
}

interface ThreadRecord extends JsonRecord {
  id: string;
  isResolved: boolean;
  comments: { nodes: JsonRecord[] };
}

// A GitHub that holds one pull request in memory, applies each write that `gh` or `git push` sends,
// and records it. `failure` makes one write call fail.
export interface GitHubFake {
  state: FeedbackGitHub;
  runGh: RunGh;
  runGit: RunGit;
  // Each write that GitHub applied, as `<kind> <target> <value>`.
  applied: string[];
  writeCalls: number;
  failure: Failure | undefined;
  // Runs after GitHub applied the write call at index `at`, as another actor would change it then.
  afterWrite: ((at: number) => void) | undefined;
  // Applies the write that a `late` failure held back.
  applyLate: () => void;
}

const viewer = 'sQVe';
const defaultRunId = 47_669_376_169;

const readText = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value : fallback;

// gh sends a value as text only after `-f`.
const readField = (ghArguments: string[], name: string): string => {
  const field = ghArguments.find(
    (argument, index) => ghArguments[index - 1] === '-f' && argument.startsWith(`${name}=`),
  );

  if (field === undefined) {
    throw new Error(`the fake expected the field ${name} in ${ghArguments.join(' ')}`);
  }

  return field.slice(name.length + 1);
};

const findThread = (state: FeedbackGitHub, id: string): ThreadRecord => {
  const thread = (state.threads as ThreadRecord[] | undefined)?.find(
    (candidate) => candidate.id === id,
  );

  if (thread === undefined) {
    throw new GhCommandError({
      message: `gh: Could not resolve to a node with the global id of '${id}'.`,
      exitStatus: 1,
    });
  }

  return thread;
};

const applyMutation = (fake: GitHubFake, ghArguments: string[]): string => {
  const query = readField(ghArguments, 'query');
  const { state } = fake;
  const id = readField(ghArguments, 'id');

  if (query.includes('updatePullRequest(')) {
    const body = readField(ghArguments, 'body');

    state.details = { ...state.details, body };
    fake.applied.push(`body ${id} ${body}`);

    return '{"data":{}}';
  }

  if (query.includes('addPullRequestReviewThreadReply(')) {
    const body = readField(ghArguments, 'body');
    const thread = findThread(state, id);
    const commentId = `reply-${fake.applied.length}`;

    thread.comments.nodes.push({
      id: commentId,
      author: account(viewer),
      body,
      createdAt: '2026-12-07T10:00:00Z',
      lastEditedAt: null,
    });

    fake.applied.push(`reply ${id} ${body}`);

    return '{"data":{}}';
  }

  if (query.includes('addComment(')) {
    const body = readField(ghArguments, 'body');
    const commentId = `comment-${fake.applied.length}`;

    state.comments = [
      ...(state.comments ?? []),
      { id: commentId, author: account(viewer), body, lastEditedAt: null },
    ];

    fake.applied.push(`summaryComment ${id} ${body}`);

    return '{"data":{}}';
  }

  if (query.includes('resolveReviewThread(')) {
    findThread(state, id).isResolved = true;
    fake.applied.push(`resolve ${id}`);

    return '{"data":{}}';
  }

  throw new Error(`the fake does not know the mutation ${query}`);
};

// A rerun starts the next attempt of the run, whose job of the same name gets a new ID.
const applyRerun = (fake: GitHubFake, path: string): string => {
  const jobId = Number(/\/actions\/jobs\/(?<id>\d+)\/rerun$/u.exec(path)?.groups?.id);
  const { state } = fake;
  const job = state.jobs?.[jobId] ?? {};
  const runId = Number(job.run_id ?? defaultRunId);
  const attempt = (state.runAttempts?.[runId] ?? 2) + 1;
  const newJobId = jobId + attempt;
  const name = readText(job.name, 'Check');

  state.runAttempts = { ...state.runAttempts, [runId]: attempt };
  state.runJobs = { ...state.runJobs, [runId]: [runJob(newJobId, name, null)] };
  state.jobs = { ...state.jobs, [newJobId]: { run_attempt: attempt, run_id: runId, name } };
  fake.applied.push(`rerun ${runId} ${jobId}`);

  return '';
};

const isPost = (ghArguments: string[]): boolean =>
  ghArguments[ghArguments.indexOf('--method') + 1] === 'POST';

const applyGhWrite = (fake: GitHubFake, ghArguments: string[]): string => {
  const [command, endpoint] = ghArguments;

  if (command !== 'api') {
    throw new Error(`the fake does not know the command ${ghArguments.join(' ')}`);
  }

  if (endpoint === 'graphql') {
    return applyMutation(fake, ghArguments);
  }

  const path = ghArguments.find((argument) => argument.startsWith('repos/')) ?? '';

  if (path.endsWith('/rerun') && isPost(ghArguments)) {
    return applyRerun(fake, path);
  }

  throw new Error(`the fake does not know the write ${ghArguments.join(' ')}`);
};

const headOf = (state: FeedbackGitHub): string =>
  readText(state.details?.headRefOid, '89a7a5dc001ed267bfef89bd12ad53a0875d3ae0');

const branchOf = (state: FeedbackGitHub): string =>
  readText(state.details?.headRefName, 'feat/read');

// git exits 1 when the remote refuses a push.
const pushRefusal = (message: string): GitCommandError =>
  new GitCommandError({ message, exitStatus: 1, isToolMissing: false });

// A push that names a lease is refused when the branch points elsewhere, as GitHub does.
const applyPush = (fake: GitHubFake, gitArguments: string[]): string => {
  const lease = gitArguments.find((argument) => argument.startsWith('--force-with-lease='));
  const expected = lease?.split(':').at(-1);
  const refspec = gitArguments.at(-1) ?? '';
  const [sha] = refspec.split(':');

  if (expected !== headOf(fake.state)) {
    throw pushRefusal('! [rejected] (stale info)');
  }

  fake.state.details = { ...fake.state.details, headRefOid: sha };
  fake.applied.push(`push ${sha}`);

  return '';
};

const isPush = (gitArguments: string[]): boolean => gitArguments[0] === 'push';

const lostAnswerMessage = 'Post "https://api.github.com/graphql": read: connection reset by peer';

// git and gh each fail as themselves when the answer of a call is lost.
const lostAnswer = (callArguments: string[]): GhCommandError | GitCommandError =>
  isPush(callArguments)
    ? new GitCommandError({ message: lostAnswerMessage, exitStatus: 128, isToolMissing: false })
    : new GhCommandError({ message: lostAnswerMessage, exitStatus: 1 });

// What git or gh prints when GitHub refuses the call. gh names an HTTP status only for REST calls.
const refusal = (callArguments: string[]): Error => {
  if (callArguments[0] === 'push') {
    return pushRefusal('! [remote rejected] (pre-receive hook declined)');
  }

  if (callArguments[1] === 'graphql') {
    return new GhCommandError({
      message: "gh: Could not resolve to a node with the global id of 'thread-0'",
      exitStatus: 1,
    });
  }

  return new GhCommandError({ message: 'gh: Validation Failed (HTTP 422)', exitStatus: 1 });
};

// Sends one write call to GitHub, unless `failure` names it.
const sendWrite = (fake: GitHubFake, apply: () => string, callArguments: string[]): string => {
  const index = fake.writeCalls;
  const failure = fake.failure?.at === index ? fake.failure.kind : undefined;

  fake.writeCalls += 1;

  if (failure === 'refused') {
    throw refusal(callArguments);
  }

  if (failure === 'lost') {
    throw lostAnswer(callArguments);
  }

  if (failure === 'late') {
    fake.applyLate = () => {
      apply();
    };

    throw lostAnswer(callArguments);
  }

  const output = apply();

  fake.afterWrite?.(index);

  if (failure === 'lostAfter') {
    throw lostAnswer(callArguments);
  }

  return output;
};

// `runGit` answers `push` and `ls-remote` from memory and passes every other call to `realGit`.
export const makeGitHubFake = (state: FeedbackGitHub, realGit: RunGit): GitHubFake => {
  const fake: GitHubFake = {
    state: structuredClone(state),
    runGh: () => '',
    runGit: realGit,
    applied: [],
    writeCalls: 0,
    failure: undefined,
    afterWrite: undefined,
    applyLate: () => undefined,
  };

  fake.runGh = (ghArguments) => {
    if (isReadCall(ghArguments) || ghArguments[0] === 'run') {
      return makeFeedbackGh(fake.state)(ghArguments);
    }

    return sendWrite(fake, () => applyGhWrite(fake, ghArguments), ghArguments);
  };

  fake.runGit = (gitArguments, environment) => {
    if (isPush(gitArguments)) {
      return sendWrite(fake, () => applyPush(fake, gitArguments), gitArguments);
    }

    if (gitArguments.includes('ls-remote')) {
      return `${headOf(fake.state)}\trefs/heads/${branchOf(fake.state)}\n`;
    }

    return realGit(gitArguments, environment);
  };

  return fake;
};
