import { Effect, Result, Schema } from 'effect';

import { keepLatestRuns, toCheckRunState, toCommitStatusState } from './checks.ts';
import type { RunIdentity } from './checks.ts';
import {
  askForPullRequestPage,
  noPage,
  pageAnswer,
  readAllPages,
  readAllPagesSync,
} from './pages.ts';
import type { PullRequestTarget } from './pages.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';
import { decodeGhResponse, failResponse } from './response.ts';
import type { GhResponseError } from './response.ts';

interface OtherCheck {
  kind: 'other';
  name: string;
  link: string | undefined;
}

// A check run of a job in a GitHub Actions workflow run. The job has the ID of its check run.
interface ActionsCheck {
  kind: 'actions';
  name: string;
  link: string | undefined;
  workflowId: number;
  runId: number;
  jobId: number;
  event: string;
}

export type FailingCheck = OtherCheck | ActionsCheck;

interface WorkflowRun {
  workflowId: number;
  runId: number;
  event: string;
}

interface CheckRun {
  id: number;
  appId: number | undefined;
  workflowRun: WorkflowRun | undefined;
}

interface ReportedCheck {
  name: string;
  link: string | undefined;
  isFailing: boolean;
  // A commit status has no check run.
  checkRun: CheckRun | undefined;
}

const checksQuery = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      statusCheckRollup {
        contexts(first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            __typename
            ... on CheckRun {
              name
              status
              conclusion
              databaseId
              detailsUrl
              checkSuite {
                app { databaseId }
                workflowRun { databaseId event workflow { databaseId } }
              }
            }
            ... on StatusContext {
              context
              state
              targetUrl
            }
          }
        }
      }
    }
  }
}`;

const checkRunAnswer = Schema.Struct({
  __typename: Schema.Literal('CheckRun'),
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  databaseId: Schema.Finite,
  detailsUrl: Schema.NullOr(Schema.String),
  checkSuite: Schema.Struct({
    app: Schema.NullOr(Schema.Struct({ databaseId: Schema.NullOr(Schema.Finite) })),
    workflowRun: Schema.NullOr(
      Schema.Struct({
        databaseId: Schema.Finite,
        event: Schema.String,
        workflow: Schema.Struct({ databaseId: Schema.Finite }),
      }),
    ),
  }),
});

const commitStatusAnswer = Schema.Struct({
  __typename: Schema.Literal('StatusContext'),
  context: Schema.String,
  state: Schema.String,
  targetUrl: Schema.NullOr(Schema.String),
});

const knownKinds: ReadonlySet<string> = new Set(['CheckRun', 'StatusContext']);

const otherKindAnswer = Schema.Struct({
  __typename: Schema.String.check(Schema.makeFilter((kind) => !knownKinds.has(kind))),
});

const checkAnswer = Schema.Union([checkRunAnswer, commitStatusAnswer, otherKindAnswer]);

type CheckAnswer = typeof checkAnswer.Type;

const decodeChecksPage = decodeGhResponse(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({
        pullRequest: Schema.Struct({
          statusCheckRollup: Schema.NullOr(Schema.Struct({ contexts: pageAnswer(checkAnswer) })),
        }),
      }),
    }),
  }),
);

// GitHub has no rollup for a head that no check has reported on.
const parseChecksPage = (output: string) =>
  Result.map(
    decodeChecksPage(output),
    (answer) => answer.data.repository.pullRequest.statusCheckRollup?.contexts ?? noPage,
  );

const toCheck = (check: CheckAnswer): Result.Result<ReportedCheck, GhResponseError> => {
  if ('checkSuite' in check) {
    const { app, workflowRun } = check.checkSuite;

    return Result.map(toCheckRunState(check.status, check.conclusion), (state) => ({
      name: check.name,
      link: check.detailsUrl ?? undefined,
      isFailing: state === 'failed',
      checkRun: {
        id: check.databaseId,
        appId: app?.databaseId ?? undefined,
        workflowRun:
          workflowRun === null
            ? undefined
            : {
                workflowId: workflowRun.workflow.databaseId,
                runId: workflowRun.databaseId,
                event: workflowRun.event,
              },
      },
    }));
  }

  if ('context' in check) {
    return Result.map(toCommitStatusState(check.state), (state) => ({
      name: check.context,
      link: check.targetUrl ?? undefined,
      isFailing: state === 'failed',
      checkRun: undefined,
    }));
  }

  const { __typename: kind } = check;

  return failResponse(`gh returned an unknown kind of check: '${kind}'`);
};

// Two workflows, or one workflow on two events, can each report a check of one name, and a passing
// one must not hide a failing one.
const identifyRun = ({ name, checkRun }: ReportedCheck): RunIdentity | undefined => {
  if (checkRun === undefined) {
    return undefined;
  }

  const { workflowId, event } = checkRun.workflowRun ?? {};
  const source = JSON.stringify([workflowId, event]);

  return { name, appId: checkRun.appId, runId: checkRun.id, source };
};

const describeCheck = (check: ReportedCheck): FailingCheck => {
  const { name, link, checkRun } = check;

  if (checkRun?.workflowRun === undefined) {
    return { kind: 'other', name, link };
  }

  return { kind: 'actions', name, link, ...checkRun.workflowRun, jobId: checkRun.id };
};

const listFailing = (checks: CheckAnswer[]): Result.Result<FailingCheck[], GhResponseError> =>
  Result.map(Result.all(checks.map(toCheck)), (reported) =>
    keepLatestRuns(reported, identifyRun)
      .filter((check) => check.isFailing)
      .map(describeCheck),
  );

export const readFailingChecks = (
  target: PullRequestTarget,
): Effect.Effect<FailingCheck[], GhCommandError | GhResponseError, Gh> =>
  readAllPages(askForPullRequestPage(target, checksQuery), parseChecksPage).pipe(
    Effect.flatMap((checks) => Effect.fromResult(listFailing(checks))),
  );

export const readFailingChecksSync = (target: PullRequestTarget, runGh: RunGh): FailingCheck[] => {
  const checks = readAllPagesSync(
    askForPullRequestPage(target, checksQuery),
    parseChecksPage,
    runGh,
  );

  return Result.getOrThrow(listFailing(checks));
};
