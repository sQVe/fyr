import { Result } from 'effect';

import {
  readBoolean,
  readNodes,
  readNumber,
  readOptionalNumber,
  readOptionalRecord,
  readRecord,
  readRecordList,
  readString,
} from './json.ts';
import type { JsonRecord } from './json.ts';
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

type ReportedCheck = ReportedRun | ReportedStatus;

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

const throwPlain = (error: GhResponseError): Error => new Error(error.message);

const readCheckRunState = (node: JsonRecord): CheckState => {
  const status = readString(node, 'status');
  const conclusion = status === 'COMPLETED' ? readString(node, 'conclusion') : null;

  return Result.getOrThrowWith(toCheckRunState(status, conclusion), throwPlain);
};

const readCommitStatusState = (node: JsonRecord): CheckState =>
  Result.getOrThrowWith(toCommitStatusState(readString(node, 'state')), throwPlain);

const readRun = (node: JsonRecord): ReportedRun => {
  const checkSuite = readRecord(node, 'checkSuite');
  const app = readOptionalRecord(checkSuite, 'app');
  const appId = app === undefined ? undefined : readOptionalNumber(app, 'databaseId');

  return {
    kind: 'run',
    name: readString(node, 'name'),
    state: readCheckRunState(node),
    isRequired: readBoolean(node, 'isRequired'),
    appId,
    runId: readNumber(node, 'databaseId'),
  };
};

const readCheck = (node: JsonRecord): ReportedCheck => {
  const kind = readString(node, '__typename');

  if (kind === 'CheckRun') {
    return readRun(node);
  }

  if (kind === 'StatusContext') {
    return {
      kind: 'status',
      name: readString(node, 'context'),
      state: readCommitStatusState(node),
      isRequired: readBoolean(node, 'isRequired'),
    };
  }

  throw new Error(`gh returned an unknown kind of check: '${kind}'`);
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

export const readChecks = (pullRequest: JsonRecord): ReportedCheck[] => {
  const rollup = readOptionalRecord(pullRequest, 'statusCheckRollup');

  if (rollup === undefined) {
    return [];
  }

  const checks = readNodes(rollup, 'contexts').map(readCheck);

  return keepLatestRuns(checks, identifyReportedRun);
};

const readRulesetChecks = (rule: JsonRecord): RequiredCheck[] => {
  const parameters = readOptionalRecord(rule, 'parameters');
  const isOtherRule = parameters === undefined || !('requiredStatusChecks' in parameters);

  if (isOtherRule) {
    return [];
  }

  return readRecordList(parameters, 'requiredStatusChecks').map((check) => ({
    name: readString(check, 'context'),
    appId: readOptionalNumber(check, 'integrationId'),
  }));
};

// GitHub applies the up-to-date flag of a rule only when the rule names at least one check.
const isUpToDateRule = (rule: JsonRecord): boolean => {
  const parameters = readOptionalRecord(rule, 'parameters');

  const isOtherRule =
    parameters === undefined || !('strictRequiredStatusChecksPolicy' in parameters);

  if (isOtherRule) {
    return false;
  }

  const namesCheck = readRecordList(parameters, 'requiredStatusChecks').length > 0;

  return readBoolean(parameters, 'strictRequiredStatusChecksPolicy') && namesCheck;
};

const isUpToDateProtection = (protection: JsonRecord): boolean => {
  const namesCheck = readRecordList(protection, 'requiredStatusChecks').length > 0;

  return readBoolean(protection, 'requiresStrictStatusChecks') && namesCheck;
};

const readRequiresUpToDateBranch = (baseRef: JsonRecord): boolean => {
  const protection = readOptionalRecord(baseRef, 'branchProtectionRule');
  const protectionRequiresIt = protection !== undefined && isUpToDateProtection(protection);

  return protectionRequiresIt || readNodes(baseRef, 'rules').some(isUpToDateRule);
};

const readProtectionChecks = (baseRef: JsonRecord): RequiredCheck[] => {
  const protection = readOptionalRecord(baseRef, 'branchProtectionRule');

  if (protection === undefined) {
    return [];
  }

  return readRecordList(protection, 'requiredStatusChecks').map((check) => {
    const app = readOptionalRecord(check, 'app');

    return {
      name: readString(check, 'context'),
      appId: app === undefined ? undefined : readOptionalNumber(app, 'databaseId'),
    };
  });
};

const readRequiredChecks = (baseRef: JsonRecord): RequiredCheck[] => [
  ...readNodes(baseRef, 'rules').flatMap(readRulesetChecks),
  ...readProtectionChecks(baseRef),
];

export const readBaseBranch = (pullRequest: JsonRecord, mayLackBase: boolean): BaseBranch => {
  const baseRef = readOptionalRecord(pullRequest, 'baseRef');

  if (baseRef !== undefined) {
    return {
      head: readString(readRecord(baseRef, 'target'), 'oid'),
      requiredChecks: readRequiredChecks(baseRef),
      requiresUpToDateBranch: readRequiresUpToDateBranch(baseRef),
    };
  }

  if (!mayLackBase) {
    throw new Error('the base branch no longer exists, so its required checks are unknown');
  }

  return { head: undefined, requiredChecks: [], requiresUpToDateBranch: false };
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
