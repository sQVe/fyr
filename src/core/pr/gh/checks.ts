import { Result, Schema } from 'effect';

import { firstPageAnswer, readFirstPage } from './pages.ts';
import { failResponse } from './response.ts';
import type { GhResponseError } from './response.ts';

export type CheckState = 'passed' | 'failed' | 'pending' | 'skipped' | 'neutral';

interface CheckResult {
  name: string;
  state: CheckState;
  isRequired: boolean;
}

export interface Check extends CheckResult {
  // The app whose check run this is. Two apps can each report a check of one name. A commit status
  // names no app, and neither does a check run without one.
  appId?: number;
}

interface ReportedRun extends CheckResult {
  kind: 'run';
  appId: number | undefined;
  runId: number;
}

interface ReportedStatus extends CheckResult {
  kind: 'status';
}

export type ReportedCheck = ReportedRun | ReportedStatus;

interface RequiredCheck {
  name: string;
  appId: number | undefined;
}

export interface RunIdentity {
  name: string;
  appId: number | undefined;
  runId: number;
  // What else tells two checks of one name and app apart, such as their workflow and event.
  source?: string;
}

interface BaseBranch {
  head: string | undefined;
  requiredChecks: RequiredCheck[];
  requiresUpToDateBranch: boolean;
}

const checkRunStates = new Map<string, CheckState>([
  ['SUCCESS', 'passed'],
  ['FAILURE', 'failed'],
  ['TIMED_OUT', 'failed'],
  ['CANCELLED', 'failed'],
  ['ACTION_REQUIRED', 'failed'],
  ['STARTUP_FAILURE', 'failed'],
  ['STALE', 'failed'],
  ['NEUTRAL', 'neutral'],
  ['SKIPPED', 'skipped'],
]);

// GraphQL spells check conclusions in upper case, while REST spells the same values in lower case.
const failedRestConclusions = [...checkRunStates.entries()]
  .filter(([, state]) => state === 'failed')
  .map(([conclusion]) => conclusion.toLowerCase());

export const failedCheckConclusions: ReadonlySet<string | undefined> = new Set(
  failedRestConclusions,
);

const commitStatusStates = new Map<string, CheckState>([
  ['SUCCESS', 'passed'],
  ['FAILURE', 'failed'],
  ['ERROR', 'failed'],
  ['PENDING', 'pending'],
  ['EXPECTED', 'pending'],
]);

export const toCheckRunState = (
  status: string,
  conclusion: string | null,
): Result.Result<CheckState, GhResponseError> => {
  if (status !== 'COMPLETED') {
    return Result.succeed('pending');
  }

  if (conclusion === null) {
    return failResponse('gh returned a completed check run without a conclusion');
  }

  const state = checkRunStates.get(conclusion);

  if (state === undefined) {
    return failResponse(`gh returned an unknown check conclusion: '${conclusion}'`);
  }

  return Result.succeed(state);
};

export const toCommitStatusState = (
  reported: string,
): Result.Result<CheckState, GhResponseError> => {
  const state = commitStatusStates.get(reported);

  if (state === undefined) {
    return failResponse(`gh returned an unknown commit status state: '${reported}'`);
  }

  return Result.succeed(state);
};

const nameRun = ({ name, appId, source }: RunIdentity): string =>
  JSON.stringify([name, appId, source]);

// A rerun leaves the earlier run of the check on the head, and the later run has the higher ID. So
// the run with the highest ID per name, app and source says how the check stands. A commit status has no
// run ID, and each one is kept.
export const keepLatestRuns = <Reported>(
  checks: Reported[],
  identifyRun: (check: Reported) => RunIdentity | undefined,
): Reported[] => {
  const latestIds = new Map<string, number>();

  for (const check of checks) {
    const run = identifyRun(check);

    if (run !== undefined) {
      const key = nameRun(run);

      latestIds.set(key, Math.max(run.runId, latestIds.get(key) ?? 0));
    }
  }

  return checks.filter((check) => {
    const run = identifyRun(check);

    return run === undefined || latestIds.get(nameRun(run)) === run.runId;
  });
};

const identifyReportedRun = (check: ReportedCheck): RunIdentity | undefined =>
  check.kind === 'run' ? check : undefined;

export const appAnswer = Schema.NullOr(Schema.Struct({ databaseId: Schema.NullOr(Schema.Int) }));

const checkRunAnswer = Schema.Struct({
  __typename: Schema.Literal('CheckRun'),
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  databaseId: Schema.Int,
  isRequired: Schema.Boolean,
  checkSuite: Schema.Struct({ app: appAnswer }),
});

const commitStatusAnswer = Schema.Struct({
  __typename: Schema.Literal('StatusContext'),
  context: Schema.String,
  state: Schema.String,
  isRequired: Schema.Boolean,
});

const knownKinds: ReadonlySet<string> = new Set(['CheckRun', 'StatusContext']);

// A kind of check that fyr does not know. It decodes only so that its kind can be named.
export const otherKindAnswer = Schema.Struct({
  __typename: Schema.String.check(Schema.makeFilter((kind) => !knownKinds.has(kind))),
});

export const checkAnswer = Schema.Union([checkRunAnswer, commitStatusAnswer, otherKindAnswer]);

const ruleAnswer = Schema.Struct({
  parameters: Schema.NullOr(
    Schema.Struct({
      strictRequiredStatusChecksPolicy: Schema.optionalKey(Schema.Boolean),
      requiredStatusChecks: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ context: Schema.String, integrationId: Schema.NullOr(Schema.Int) }),
        ),
      ),
    }),
  ),
});

const protectionAnswer = Schema.Struct({
  requiresStrictStatusChecks: Schema.Boolean,
  requiredStatusChecks: Schema.Array(Schema.Struct({ context: Schema.String, app: appAnswer })),
});

export const baseRefAnswer = Schema.Struct({
  target: Schema.Struct({ oid: Schema.String }),
  branchProtectionRule: Schema.NullOr(protectionAnswer),
  rules: firstPageAnswer(ruleAnswer),
});

type CheckAnswer = typeof checkAnswer.Type;

type RuleAnswer = typeof ruleAnswer.Type;

type ProtectionAnswer = typeof protectionAnswer.Type;

type BaseRefAnswer = typeof baseRefAnswer.Type;

export const unknownKind = ({
  __typename: kind,
}: {
  __typename: string;
}): Result.Result<never, GhResponseError> =>
  failResponse(`gh returned an unknown kind of check: '${kind}'`);

const toReportedCheck = (check: CheckAnswer): Result.Result<ReportedCheck, GhResponseError> => {
  if ('checkSuite' in check) {
    return Result.map(toCheckRunState(check.status, check.conclusion), (state) => ({
      kind: 'run' as const,
      name: check.name,
      state,
      isRequired: check.isRequired,
      appId: check.checkSuite.app?.databaseId ?? undefined,
      runId: check.databaseId,
    }));
  }

  if ('context' in check) {
    return Result.map(toCommitStatusState(check.state), (state) => ({
      kind: 'status' as const,
      name: check.context,
      state,
      isRequired: check.isRequired,
    }));
  }

  return unknownKind(check);
};

export const toReportedChecks = (
  checks: readonly CheckAnswer[],
): Result.Result<ReportedCheck[], GhResponseError> =>
  Result.map(Result.all(checks.map(toReportedCheck)), (reported) =>
    keepLatestRuns(reported, identifyReportedRun),
  );

const readRulesetChecks = ({ parameters }: RuleAnswer): RequiredCheck[] =>
  (parameters?.requiredStatusChecks ?? []).map((check) => ({
    name: check.context,
    appId: check.integrationId ?? undefined,
  }));

// GitHub applies the up-to-date flag of a rule only when the rule names at least one check.
const isUpToDateRule = ({ parameters }: RuleAnswer): boolean => {
  const namesCheck = (parameters?.requiredStatusChecks ?? []).length > 0;

  return parameters?.strictRequiredStatusChecksPolicy === true && namesCheck;
};

const isUpToDateProtection = (protection: ProtectionAnswer): boolean =>
  protection.requiresStrictStatusChecks && protection.requiredStatusChecks.length > 0;

const readProtectionChecks = (protection: ProtectionAnswer | null): RequiredCheck[] =>
  (protection?.requiredStatusChecks ?? []).map((check) => ({
    name: check.context,
    appId: check.app?.databaseId ?? undefined,
  }));

export const toBaseBranch = (
  baseRef: BaseRefAnswer | null,
  mayLackBase: boolean,
): Result.Result<BaseBranch, GhResponseError> => {
  if (baseRef === null) {
    if (!mayLackBase) {
      return failResponse('the base branch no longer exists, so its required checks are unknown');
    }

    return Result.succeed({ head: undefined, requiredChecks: [], requiresUpToDateBranch: false });
  }

  const protection = baseRef.branchProtectionRule;
  const protectionRequiresIt = protection !== null && isUpToDateProtection(protection);

  return Result.map(readFirstPage(baseRef.rules, 'rules'), (rules) => ({
    head: baseRef.target.oid,
    requiredChecks: [...rules.flatMap(readRulesetChecks), ...readProtectionChecks(protection)],
    requiresUpToDateBranch: protectionRequiresIt || rules.some(isUpToDateRule),
  }));
};

// gh does not say which app set a commit status, so GitHub's own required mark stands in for it.
export const satisfies = (check: ReportedCheck, required: RequiredCheck): boolean => {
  if (check.name !== required.name) {
    return false;
  }

  if (required.appId === undefined) {
    return true;
  }

  return check.kind === 'run' ? check.appId === required.appId : check.isRequired;
};

export const nameApp = (check: ReportedCheck): { appId?: number } => {
  const appId = check.kind === 'run' ? check.appId : undefined;

  return appId === undefined ? {} : { appId };
};
