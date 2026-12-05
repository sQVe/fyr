import { spawnSync } from 'node:child_process';

export type RunGh = (ghArguments: string[]) => string;

export type CheckState = 'passed' | 'failed' | 'pending' | 'skipped' | 'neutral';

interface Check {
  name: string;
  state: CheckState;
  isRequired: boolean;
}

type BotReviewState = 'this-head' | 'earlier-head' | 'pending';

export interface BotReview {
  login: string;
  state: BotReviewState;
}

export interface PullRequestFacts {
  head: string;
  isDraft: boolean;
  checks: Check[];
  missingCheckNames: string[];
  botReviews: BotReview[];
  unresolvedThreads: number;
  changesRequestedBy: string[];
  mergeState: string;
  mergeable: string;
}

type JsonRecord = Record<string, unknown>;

interface ReportedRun extends Check {
  kind: 'run';
  appId: number | undefined;
  startedAt: string;
}

interface ReportedStatus extends Check {
  kind: 'status';
}

type ReportedCheck = ReportedRun | ReportedStatus;

interface RequiredCheck {
  name: string;
  appId: number | undefined;
}

const maxOutputBytes = 1_073_741_824;

export const runGhProcess: RunGh = (ghArguments) => {
  const result = spawnSync('gh', ghArguments, { encoding: 'utf8', maxBuffer: maxOutputBytes });

  if (result.error !== undefined) {
    throw new Error(`gh could not start: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || `gh exited with status ${result.status}`;

    throw new Error(detail);
  }

  return result.stdout;
};

// Every list asks for one page. `readNodes` refuses a list that has a second page.
const pullRequestQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      isDraft
      mergeable
      mergeStateStatus
      baseRef {
        branchProtectionRule { requiredStatusCheckContexts }
        rules(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            parameters {
              ... on RequiredStatusChecksParameters {
                requiredStatusChecks { context integrationId }
              }
            }
          }
        }
      }
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes { isResolved }
      }
      reviews(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          state
          author { __typename login }
          commit { oid }
        }
      }
      reviewRequests(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          requestedReviewer {
            __typename
            ... on Bot { login }
          }
        }
      }
      latestOpinionatedReviews(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          state
          author { __typename login }
        }
      }
      statusCheckRollup {
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            __typename
            ... on CheckRun {
              name
              status
              conclusion
              startedAt
              isRequired(pullRequestNumber: $number)
              checkSuite { app { databaseId } }
            }
            ... on StatusContext {
              context
              state
              isRequired(pullRequestNumber: $number)
            }
          }
        }
      }
    }
  }
}`;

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

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRecordList = (value: unknown): value is JsonRecord[] =>
  Array.isArray(value) && value.every(isRecord);

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const unexpected = (key: string, expected: string): Error =>
  new Error(`gh returned an unexpected response: '${key}' is not ${expected}`);

const readString = (owner: JsonRecord, key: string): string => {
  const value = owner[key];

  if (typeof value !== 'string') {
    throw unexpected(key, 'a string');
  }

  return value;
};

const readBoolean = (owner: JsonRecord, key: string): boolean => {
  const value = owner[key];

  if (typeof value !== 'boolean') {
    throw unexpected(key, 'a boolean');
  }

  return value;
};

const readOptionalString = (owner: JsonRecord, key: string): string | undefined => {
  const value = owner[key];

  if (value === null) {
    return undefined;
  }

  if (typeof value !== 'string') {
    throw unexpected(key, 'a string or null');
  }

  return value;
};

const readNumber = (owner: JsonRecord, key: string): number => {
  const value = owner[key];

  if (typeof value !== 'number') {
    throw unexpected(key, 'a number');
  }

  return value;
};

const readOptionalNumber = (owner: JsonRecord, key: string): number | undefined => {
  const value = owner[key];

  if (value === null) {
    return undefined;
  }

  if (typeof value !== 'number') {
    throw unexpected(key, 'a number or null');
  }

  return value;
};

const readRecord = (owner: JsonRecord, key: string): JsonRecord => {
  const value = owner[key];

  if (!isRecord(value)) {
    throw unexpected(key, 'an object');
  }

  return value;
};

const readOptionalRecord = (owner: JsonRecord, key: string): JsonRecord | undefined => {
  const value = owner[key];

  if (value === null) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw unexpected(key, 'an object or null');
  }

  return value;
};

const readRecordList = (owner: JsonRecord, key: string): JsonRecord[] => {
  const value = owner[key];

  if (!isRecordList(value)) {
    throw unexpected(key, 'a list of objects');
  }

  return value;
};

const readNodes = (owner: JsonRecord, key: string): JsonRecord[] => {
  const list = readRecord(owner, key);
  const pageInfo = readRecord(list, 'pageInfo');

  if (readBoolean(pageInfo, 'hasNextPage')) {
    throw new Error(
      `gh returned more than 100 entries in '${key}', and fyr reads only the first 100`,
    );
  }

  return readRecordList(list, 'nodes');
};

const readCheckRunState = (node: JsonRecord): CheckState => {
  if (readString(node, 'status') !== 'COMPLETED') {
    return 'pending';
  }

  const conclusion = readString(node, 'conclusion');
  const state = checkRunStates.get(conclusion);

  if (state === undefined) {
    throw new Error(`gh returned an unknown check conclusion: '${conclusion}'`);
  }

  return state;
};

const readCommitStatusState = (node: JsonRecord): CheckState => {
  const reported = readString(node, 'state');
  const state = commitStatusStates.get(reported);

  if (state === undefined) {
    throw new Error(`gh returned an unknown commit status state: '${reported}'`);
  }

  return state;
};

// A run that has not started was queued after every run that has, so this sorts after any start
// time and makes that run the latest one.
const notStarted = '9999';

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
    startedAt: readOptionalString(node, 'startedAt') ?? notStarted,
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

// A rerun leaves the earlier run of the check on the head, so only the latest run per name and app
// says how the check stands.
const keepLatestRuns = (checks: ReportedCheck[]): ReportedCheck[] => {
  const latestRuns = new Map<string, ReportedRun>();
  const statuses: ReportedStatus[] = [];

  for (const check of checks) {
    if (check.kind === 'status') {
      statuses.push(check);
    } else {
      const key = JSON.stringify([check.name, check.appId]);
      const latest = latestRuns.get(key);
      const isLatest = latest === undefined || check.startedAt > latest.startedAt;

      if (isLatest) {
        latestRuns.set(key, check);
      }
    }
  }

  return [...latestRuns.values(), ...statuses];
};

const readChecks = (pullRequest: JsonRecord): ReportedCheck[] => {
  const rollup = readOptionalRecord(pullRequest, 'statusCheckRollup');

  if (rollup === undefined) {
    return [];
  }

  const checks = readNodes(rollup, 'contexts').map(readCheck);

  return keepLatestRuns(checks);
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

const readProtectionChecks = (baseRef: JsonRecord): RequiredCheck[] => {
  const protection = readOptionalRecord(baseRef, 'branchProtectionRule');

  if (protection === undefined) {
    return [];
  }

  const contexts = protection['requiredStatusCheckContexts'];

  if (!isStringList(contexts)) {
    throw unexpected('requiredStatusCheckContexts', 'a list of strings');
  }

  return contexts.map((name) => ({ name, appId: undefined }));
};

const readRequiredChecks = (pullRequest: JsonRecord): RequiredCheck[] => {
  const baseRef = readOptionalRecord(pullRequest, 'baseRef');

  if (baseRef === undefined) {
    throw new Error('the base branch no longer exists, so its required checks are unknown');
  }

  return [
    ...readNodes(baseRef, 'rules').flatMap(readRulesetChecks),
    ...readProtectionChecks(baseRef),
  ];
};

// gh does not say which app set a commit status, so GitHub's own required mark stands in for it.
const satisfies = (check: ReportedCheck, required: RequiredCheck): boolean => {
  if (check.name !== required.name) {
    return false;
  }

  if (required.appId === undefined) {
    return true;
  }

  return check.kind === 'run' ? check.appId === required.appId : check.isRequired;
};

const readAuthor = (review: JsonRecord): { login: string; isBot: boolean } | undefined => {
  const author = readOptionalRecord(review, 'author');

  if (author === undefined) {
    return undefined;
  }

  return { login: readString(author, 'login'), isBot: readString(author, '__typename') === 'Bot' };
};

const readRequestedBots = (pullRequest: JsonRecord): string[] => {
  const logins: string[] = [];

  for (const request of readNodes(pullRequest, 'reviewRequests')) {
    const reviewer = readOptionalRecord(request, 'requestedReviewer');
    const isBot = reviewer !== undefined && readString(reviewer, '__typename') === 'Bot';

    if (isBot) {
      logins.push(readString(reviewer, 'login'));
    }
  }

  return logins;
};

// A bot that is a requested reviewer has not reviewed the head yet, whatever it reviewed before.
const readBotReviews = (pullRequest: JsonRecord, head: string): BotReview[] => {
  const stateByLogin = new Map<string, BotReviewState>();

  for (const review of readNodes(pullRequest, 'reviews')) {
    const author = readAuthor(review);
    const commit = readOptionalRecord(review, 'commit');
    const isSubmitted = readString(review, 'state') !== 'PENDING';
    const isOnHead = commit !== undefined && readString(commit, 'oid') === head;

    if (author?.isBot === true && isSubmitted) {
      const reviewedHead = stateByLogin.get(author.login) === 'this-head' || isOnHead;
      const state = reviewedHead ? 'this-head' : 'earlier-head';

      stateByLogin.set(author.login, state);
    }
  }

  for (const login of readRequestedBots(pullRequest)) {
    stateByLogin.set(login, 'pending');
  }

  return [...stateByLogin].map(([login, state]) => ({ login, state }));
};

const readChangeRequesters = (pullRequest: JsonRecord): string[] => {
  const requesters: string[] = [];

  for (const review of readNodes(pullRequest, 'latestOpinionatedReviews')) {
    const author = readAuthor(review);
    const requestsChanges = readString(review, 'state') === 'CHANGES_REQUESTED';

    if (requestsChanges && author?.isBot !== true) {
      requesters.push(author?.login ?? 'ghost');
    }
  }

  return requesters;
};

const parseJson = (output: string): unknown => {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error('gh returned output that is not JSON');
  }
};

const readRepository = (output: string): JsonRecord => {
  const response = parseJson(output);

  if (!isRecord(response)) {
    throw new Error('gh returned an unexpected response: the response is not an object');
  }

  const data = readRecord(response, 'data');

  return readRecord(data, 'repository');
};

const parsePullRequest = (output: string): PullRequestFacts => {
  const repository = readRepository(output);
  const pullRequest = readRecord(repository, 'pullRequest');
  const head = readString(pullRequest, 'headRefOid');
  const reportedChecks = readChecks(pullRequest);
  const requiredChecks = readRequiredChecks(pullRequest);

  const checks = reportedChecks.map((check) => ({
    name: check.name,
    state: check.state,
    isRequired: check.isRequired || requiredChecks.some((required) => satisfies(check, required)),
  }));

  const missingCheckNames = requiredChecks
    .filter((required) => !reportedChecks.some((check) => satisfies(check, required)))
    .map((required) => required.name);

  const unresolvedThreads = readNodes(pullRequest, 'reviewThreads').filter(
    (thread) => !readBoolean(thread, 'isResolved'),
  );

  return {
    head,
    isDraft: readBoolean(pullRequest, 'isDraft'),
    checks,
    missingCheckNames: [...new Set(missingCheckNames)].toSorted(),
    botReviews: readBotReviews(pullRequest, head),
    unresolvedThreads: unresolvedThreads.length,
    changesRequestedBy: readChangeRequesters(pullRequest),
    mergeState: readString(pullRequest, 'mergeStateStatus'),
    mergeable: readString(pullRequest, 'mergeable'),
  };
};

// gh fills `{owner}` and `{repo}` from the repository of the working directory, or from `GH_REPO`.
export const readPullRequest = (number: number, runGh: RunGh): PullRequestFacts => {
  const output = runGh([
    'api',
    'graphql',
    '-F',
    'owner={owner}',
    '-F',
    'name={repo}',
    '-F',
    `number=${number}`,
    '-f',
    `query=${pullRequestQuery}`,
  ]);

  return parsePullRequest(output);
};

const branchQuery = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: OPEN, first: 100) {
      pageInfo { hasNextPage }
      nodes { number isCrossRepository }
    }
  }
}`;

// gh fills `{branch}` from the branch that is checked out in the working directory. A fork can
// open a pull request from a branch of the same name, and that one is never the caller's.
export const findBranchPullRequest = (runGh: RunGh): number => {
  const output = runGh([
    'api',
    'graphql',
    '-F',
    'owner={owner}',
    '-F',
    'name={repo}',
    '-F',
    'branch={branch}',
    '-f',
    `query=${branchQuery}`,
  ]);

  const repository = readRepository(output);

  const [first, second] = readNodes(repository, 'pullRequests')
    .filter((node) => !readBoolean(node, 'isCrossRepository'))
    .map((node) => readNumber(node, 'number'));

  if (first === undefined) {
    throw new Error(
      'no open pull request from this repository has the current branch as its head; ' +
        'pass a pull request number',
    );
  }

  if (second !== undefined) {
    throw new Error(
      `the open pull requests #${first} and #${second} both have the current branch as their ` +
        'head; pass a pull request number',
    );
  }

  return first;
};
