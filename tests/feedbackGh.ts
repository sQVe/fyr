import { GhCommandError } from '../src/core/pr/gh/gh.ts';
import type { RunGh } from '../src/core/pr/gh/gh.ts';
import {
  makeChecksResponse,
  makeDetailsResponse,
  makeJobResponse,
  makeListResponse,
  makeRunJobsResponse,
  makeRunsResponse,
  makeThreadCommentsResponse,
  makeThreadsResponse,
  page,
} from './feedbackResponse.ts';
import { makePullRequestResponse } from './pullRequestResponse.ts';

type JsonRecord = Record<string, unknown>;

// What GitHub holds about one pull request, for a `gh` that answers each read from it. Every list
// has one page. A login without a permission can read, and a job without a log has none to serve.
export interface FeedbackGitHub {
  details?: JsonRecord;
  // Laid over a pull request that is ready at the head of `details`, for the read of the facts that
  // `pr status` judges.
  pullRequest?: JsonRecord;
  threads?: JsonRecord[];
  reviews?: JsonRecord[];
  comments?: JsonRecord[];
  checks?: JsonRecord[];
  permissions?: Record<string, string>;
  jobs?: Record<number, JsonRecord>;
  baseRuns?: JsonRecord[];
  runJobs?: Record<number, JsonRecord[]>;
  // The latest attempt of each run. A run without one is at the attempt that a job reports.
  runAttempts?: Record<number, number>;
  logs?: Record<number, string>;
}

const answerQuery = (query: string, gitHub: FeedbackGitHub): string => {
  if (query.includes('mergeStateStatus')) {
    const reportedHead = gitHub.details?.headRefOid;
    const defaultHead = typeof reportedHead === 'string' ? { headRefOid: reportedHead } : {};

    return makePullRequestResponse({ ...defaultHead, ...gitHub.pullRequest });
  }

  if (query.includes('reviewThreads(')) {
    return makeThreadsResponse(page(gitHub.threads ?? []));
  }

  if (query.includes('node(id:')) {
    return makeThreadCommentsResponse(page([]));
  }

  if (query.includes('reviews(')) {
    return makeListResponse('reviews', page(gitHub.reviews ?? []));
  }

  if (query.includes('statusCheckRollup')) {
    return makeChecksResponse(page(gitHub.checks ?? []));
  }

  if (query.includes('comments(')) {
    return makeListResponse('comments', page(gitHub.comments ?? []));
  }

  return makeDetailsResponse(gitHub.details);
};

const answerRest = (path: string, gitHub: FeedbackGitHub): string => {
  const permission = /\/collaborators\/(?<login>[^/]+)\/permission$/u.exec(path);
  const job = /\/actions\/jobs\/(?<id>\d+)$/u.exec(path);
  const runJobs = /\/actions\/runs\/(?<id>\d+)\/attempts\/\d+\/jobs/u.exec(path);
  const run = /\/actions\/runs\/(?<id>\d+)$/u.exec(path);

  if (permission?.groups?.login !== undefined) {
    return JSON.stringify({ permission: gitHub.permissions?.[permission.groups.login] ?? 'read' });
  }

  if (job?.groups?.id !== undefined) {
    return makeJobResponse(gitHub.jobs?.[Number(job.groups.id)]);
  }

  if (runJobs?.groups?.id !== undefined) {
    return makeRunJobsResponse([gitHub.runJobs?.[Number(runJobs.groups.id)] ?? []]);
  }

  if (run?.groups?.id !== undefined) {
    return JSON.stringify({ run_attempt: gitHub.runAttempts?.[Number(run.groups.id)] ?? 2 });
  }

  if (/\/actions\/workflows\/\d+\/runs$/u.test(path)) {
    return makeRunsResponse(gitHub.baseRuns ?? []);
  }

  throw new Error(`the test did not expect gh to read ${path}`);
};

const answerLog = (jobId: string | undefined, gitHub: FeedbackGitHub): string => {
  const log = gitHub.logs?.[Number(jobId)];

  if (log === undefined) {
    throw new GhCommandError({
      message: `failed to get job: HTTP 404: Not Found (job ${jobId})`,
      exitStatus: 1,
    });
  }

  return log;
};

// A `gh` that answers every read of `fyr pr feedback` from `gitHub` and records each call.
export const makeFeedbackGh =
  (gitHub: FeedbackGitHub, calls: string[][] = []): RunGh =>
  (ghArguments) => {
    calls.push(ghArguments);

    if (ghArguments[0] === 'run') {
      return answerLog(ghArguments[ghArguments.indexOf('--job') + 1], gitHub);
    }

    const query = ghArguments.find((argument) => argument.startsWith('query='));

    if (query !== undefined) {
      return answerQuery(query, gitHub);
    }

    const path = ghArguments.find((argument) => argument.startsWith('repos/')) ?? '';

    return answerRest(path, gitHub);
  };

// Says whether a call asks for the runs of a workflow.
export const isRunsCall = (ghArguments: string[]): boolean =>
  ghArguments.some((argument) => argument.endsWith('/runs'));

// Says whether a call asks for the permission of a login.
export const isPermissionCall = (ghArguments: string[]): boolean =>
  ghArguments.some((argument) => argument.endsWith('/permission'));
