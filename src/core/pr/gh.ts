import { spawnSync } from 'node:child_process';

export type RunGh = (ghArguments: string[]) => string;

export type CheckState = 'passed' | 'failed' | 'pending' | 'skipped' | 'neutral';

interface CheckResult {
  name: string;
  state: CheckState;
  isRequired: boolean;
}

interface Check extends CheckResult {
  // The app whose check run this is. Two apps can each report a check of one name. A commit status
  // names no app, and neither does a check run without one.
  appId?: number;
}

type BotReviewState = 'this-head' | 'earlier-head' | 'pending';

export interface BotReview {
  login: string;
  state: BotReviewState;
  // The reviews of the head that the bot submitted, which stay while the bot is asked again.
  reviewIdsOnHead: string[];
}

export type PullRequestState = 'open' | 'merged' | 'closed';

export type Activity =
  | { kind: 'comment' | 'reply'; id: string; login: string }
  | { kind: 'review'; id: string; login: string; state: string };

export interface PullRequestFacts {
  // The node ID, which stays when the repository is renamed or moved. The address does not.
  id: string;
  url: string;
  state: PullRequestState;
  head: string;
  // The commit that the base branch points at. A pull request that ended can outlive that branch.
  baseHead: string | undefined;
  // The paths of the first 100 files that the pull request changes.
  changedFiles: string[];
  isDraft: boolean;
  checks: Check[];
  missingCheckNames: string[];
  botReviews: BotReview[];
  unresolvedThreads: number;
  changesRequestedBy: string[];
  mergeState: string;
  mergeable: string;
  requiresUpToDateBranch: boolean;
  activityByOthers: Activity[];
}

type JsonRecord = Record<string, unknown>;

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

type Reader = 'verdict' | 'watcher';

interface BaseBranch {
  head: string | undefined;
  requiredChecks: RequiredCheck[];
  requiresUpToDateBranch: boolean;
}

// What the base branch changed between two of its heads, when GitHub can say.
export type BaseChanges = { outcome: 'listed'; files: string[] } | { outcome: 'unknown' };

interface Comparison {
  // Whether the second commit of the compare lacks commits of the first.
  hasLostCommits: boolean;
  files: string[];
}

// A repository that a watcher names in each of its calls of gh.
export interface Repository {
  owner: string;
  name: string;
}

export type ListenResult =
  | { outcome: 'event' }
  | { outcome: 'timeout' }
  | { outcome: 'failed'; message: string };

export class GhExitError extends Error {
  readonly exitStatus: number | null;

  constructor(message: string, exitStatus: number | null) {
    super(message);
    this.name = 'GhExitError';
    this.exitStatus = exitStatus;
  }
}

const maxOutputBytes = 1_073_741_824;

// How the second commit of a compare can stand to the first, and whether it then lacks commits of
// the first.
const lostCommitsByStatus = new Map<string, boolean>([
  ['ahead', false],
  ['identical', false],
  ['behind', true],
  ['diverged', true],
]);

export const runGhProcess: RunGh = (ghArguments) => {
  const result = spawnSync('gh', ghArguments, { encoding: 'utf8', maxBuffer: maxOutputBytes });

  if (result.error !== undefined) {
    throw new Error(`gh could not start: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const detail = result.stderr.trim() || `gh exited with status ${result.status}`;

    throw new GhExitError(detail, result.status);
  }

  return result.stdout;
};

// A list that asks for its first page is read with `readNodes`, which refuses a second page. A list
// that asks for its last page holds the newest entries, and older ones are not needed. The list of
// files asks for no page mark, so a pull request that changes more than 100 files is still read.
const pullRequestQuery = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      url
      state
      author { login }
      headRefOid
      isDraft
      mergeable
      mergeStateStatus
      baseRef {
        target { oid }
        branchProtectionRule {
          requiresStrictStatusChecks
          requiredStatusChecks { context app { databaseId } }
        }
        rules(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            parameters {
              ... on RequiredStatusChecksParameters {
                strictRequiredStatusChecksPolicy
                requiredStatusChecks { context integrationId }
              }
            }
          }
        }
      }
      files(first: 100) {
        nodes { path }
      }
      comments(last: 100) {
        nodes { id author { login } }
      }
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          isResolved
          comments(last: 100) {
            nodes { id author { login } replyTo { id } pullRequestReview { id } }
          }
        }
      }
      reviews(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          id
          state
          body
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
              databaseId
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

const pullRequestStates = new Map<string, PullRequestState>([
  ['OPEN', 'open'],
  ['MERGED', 'merged'],
  ['CLOSED', 'closed'],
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

const readLatestNodes = (owner: JsonRecord, key: string): JsonRecord[] => {
  const list = readRecord(owner, key);

  return readRecordList(list, 'nodes');
};

const readState = (pullRequest: JsonRecord): PullRequestState => {
  const reported = readString(pullRequest, 'state');
  const state = pullRequestStates.get(reported);

  if (state === undefined) {
    throw new Error(`gh returned an unknown pull request state: '${reported}'`);
  }

  return state;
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

// A rerun leaves the earlier run of the check on the head, and the later run has the higher ID. So
// the run with the highest ID per name and app says how the check stands. A commit status has no
// run ID, and each one is kept.
const keepLatestRuns = (checks: ReportedCheck[]): ReportedCheck[] => {
  const runs = checks.filter((check) => check.kind === 'run');
  const statuses = checks.filter((check) => check.kind === 'status');
  const latestRuns = new Map<string, ReportedRun>();

  for (const run of runs.toSorted((left, right) => left.runId - right.runId)) {
    const key = JSON.stringify([run.name, run.appId]);

    latestRuns.set(key, run);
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

const readBaseBranch = (pullRequest: JsonRecord, mayLackBase: boolean): BaseBranch => {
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

// GitHub has no list of the files when it cannot make the diff of the pull request.
const readChangedFiles = (pullRequest: JsonRecord): string[] => {
  const files = readOptionalRecord(pullRequest, 'files');
  const nodes = files === undefined ? [] : readRecordList(files, 'nodes');

  return nodes.map((file) => readString(file, 'path'));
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

const nameApp = (check: ReportedCheck): { appId?: number } => {
  const appId = check.kind === 'run' ? check.appId : undefined;

  return appId === undefined ? {} : { appId };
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
  const reviewIdsByLogin = new Map<string, string[]>();
  const requestedBots = readRequestedBots(pullRequest);

  for (const review of readNodes(pullRequest, 'reviews')) {
    const author = readAuthor(review);
    const commit = readOptionalRecord(review, 'commit');
    const isSubmitted = readString(review, 'state') !== 'PENDING';
    const isOnHead = commit !== undefined && readString(commit, 'oid') === head;

    if (author?.isBot === true && isSubmitted) {
      const earlierIds = reviewIdsByLogin.get(author.login) ?? [];
      const newIds = isOnHead ? [readString(review, 'id')] : [];

      reviewIdsByLogin.set(author.login, [...earlierIds, ...newIds]);
    }
  }

  for (const login of requestedBots) {
    reviewIdsByLogin.set(login, reviewIdsByLogin.get(login) ?? []);
  }

  return [...reviewIdsByLogin].map(([login, reviewIdsOnHead]) => {
    const reviewedState = reviewIdsOnHead.length > 0 ? 'this-head' : 'earlier-head';
    const state = requestedBots.includes(login) ? 'pending' : reviewedState;

    return { login, state, reviewIdsOnHead };
  });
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

// GitHub shows the writing of a deleted account under the name `ghost`.
const readLogin = (owner: JsonRecord): string => {
  const author = readOptionalRecord(owner, 'author');

  return author === undefined ? 'ghost' : readString(author, 'login');
};

const readComments = (pullRequest: JsonRecord): Activity[] =>
  readLatestNodes(pullRequest, 'comments').map((comment) => ({
    kind: 'comment',
    id: readString(comment, 'id'),
    login: readLogin(comment),
  }));

const listThreadComments = (pullRequest: JsonRecord): JsonRecord[] =>
  readNodes(pullRequest, 'reviewThreads').flatMap((thread) => readLatestNodes(thread, 'comments'));

const isReply = (comment: JsonRecord): boolean =>
  readOptionalRecord(comment, 'replyTo') !== undefined;

const readReviewId = (comment: JsonRecord): string | undefined => {
  const review = readOptionalRecord(comment, 'pullRequestReview');

  return review === undefined ? undefined : readString(review, 'id');
};

// GitHub makes a review for each reply that is written on its own. Such a review holds replies and
// starts no thread.
const listReplyReviewIds = (pullRequest: JsonRecord): Set<string | undefined> => {
  const comments = listThreadComments(pullRequest);
  const starters = comments.filter((comment) => !isReply(comment));
  const starterReviewIds = new Set(starters.map(readReviewId));
  const reviewIds = comments.map(readReviewId);

  return new Set(reviewIds.filter((id) => !starterReviewIds.has(id)));
};

// Only its author sees a review that is not submitted yet. A review that only holds replies, and
// gives no verdict and no summary, is listed as its replies.
const readSubmittedReviews = (pullRequest: JsonRecord): Activity[] => {
  const replyReviewIds = listReplyReviewIds(pullRequest);

  const holdsOnlyReplies = (review: JsonRecord): boolean => {
    const hasNoSummary = readString(review, 'body').trim() === '';
    const isComment = readString(review, 'state') === 'COMMENTED';

    return hasNoSummary && isComment && replyReviewIds.has(readString(review, 'id'));
  };

  return readNodes(pullRequest, 'reviews')
    .filter((review) => readString(review, 'state') !== 'PENDING' && !holdsOnlyReplies(review))
    .map((review) => ({
      kind: 'review',
      id: readString(review, 'id'),
      login: readLogin(review),
      state: readString(review, 'state'),
    }));
};

// The first comment of a thread belongs to a review, which is listed as such.
const readReplies = (pullRequest: JsonRecord): Activity[] =>
  listThreadComments(pullRequest)
    .filter(isReply)
    .map((comment) => ({
      kind: 'reply',
      id: readString(comment, 'id'),
      login: readLogin(comment),
    }));

const readActivityByOthers = (pullRequest: JsonRecord, viewer: JsonRecord): Activity[] => {
  const ownLogins = new Set([readLogin(pullRequest), readString(viewer, 'login')]);

  const activity = [
    ...readComments(pullRequest),
    ...readSubmittedReviews(pullRequest),
    ...readReplies(pullRequest),
  ];

  return activity.filter((entry) => !ownLogins.has(entry.login));
};

const parseJson = (output: string): unknown => {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error('gh returned output that is not JSON');
  }
};

const readResponse = (output: string): JsonRecord => {
  const response = parseJson(output);

  if (!isRecord(response)) {
    throw new Error('gh returned an unexpected response: the response is not an object');
  }

  return response;
};

const readData = (output: string): JsonRecord => readRecord(readResponse(output), 'data');

const parsePullRequest = (output: string, reader: Reader): PullRequestFacts => {
  const data = readData(output);
  const repository = readRecord(data, 'repository');
  const pullRequest = readRecord(repository, 'pullRequest');
  const viewer = readRecord(data, 'viewer');
  const head = readString(pullRequest, 'headRefOid');
  const state = readState(pullRequest);
  const mayLackBase = reader === 'watcher' && state !== 'open';
  const baseBranch = readBaseBranch(pullRequest, mayLackBase);
  const { requiredChecks, requiresUpToDateBranch } = baseBranch;
  const reportedChecks = readChecks(pullRequest);

  const checks = reportedChecks.map((check) => ({
    name: check.name,
    state: check.state,
    isRequired: check.isRequired || requiredChecks.some((required) => satisfies(check, required)),
    ...nameApp(check),
  }));

  const missingCheckNames = requiredChecks
    .filter((required) => !reportedChecks.some((check) => satisfies(check, required)))
    .map((required) => required.name);

  const unresolvedThreads = readNodes(pullRequest, 'reviewThreads').filter(
    (thread) => !readBoolean(thread, 'isResolved'),
  );

  return {
    id: readString(pullRequest, 'id'),
    url: readString(pullRequest, 'url'),
    state,
    head,
    baseHead: baseBranch.head,
    changedFiles: readChangedFiles(pullRequest),
    isDraft: readBoolean(pullRequest, 'isDraft'),
    checks,
    missingCheckNames: [...new Set(missingCheckNames)].toSorted(),
    botReviews: readBotReviews(pullRequest, head),
    unresolvedThreads: unresolvedThreads.length,
    changesRequestedBy: readChangeRequesters(pullRequest),
    mergeState: readString(pullRequest, 'mergeStateStatus'),
    mergeable: readString(pullRequest, 'mergeable'),
    requiresUpToDateBranch,
    activityByOthers: readActivityByOthers(pullRequest, viewer),
  };
};

// gh fills `{owner}` and `{repo}` from the repository of the working directory, or from `GH_REPO`.
// It does so again for every call, so its answer can change between two calls, as after
// `gh repo set-default`.
const repositoryOfGh = ['-F', 'owner={owner}', '-F', 'name={repo}'];

// Names a repository as it is written. `-f` keeps gh from reading a name such as `123` or `true`
// as anything but text.
const nameRepository = (repository: Repository): string[] => [
  '-f',
  `owner=${repository.owner}`,
  '-f',
  `name=${repository.name}`,
];

const fetchPullRequest = (repositoryFields: string[], number: number, runGh: RunGh): string =>
  runGh([
    'api',
    'graphql',
    ...repositoryFields,
    '-F',
    `number=${number}`,
    '-f',
    `query=${pullRequestQuery}`,
  ]);

// Reads a pull request for a verdict on it, which needs the rules of its base branch.
export const readPullRequest = (number: number, runGh: RunGh): PullRequestFacts => {
  const output = fetchPullRequest(repositoryOfGh, number, runGh);

  return parsePullRequest(output, 'verdict');
};

// Reads a pull request for a watcher. A pull request that merged or closed can outlive its base
// branch, and a watcher still reports how it ended. No rule of the base applies to it then.
export const readWatchedPullRequest = (
  repository: Repository,
  number: number,
  runGh: RunGh,
): PullRequestFacts => {
  const repositoryFields = nameRepository(repository);
  const output = fetchPullRequest(repositoryFields, number, runGh);

  return parsePullRequest(output, 'watcher');
};

const repositoryQuery = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    owner { login }
    name
  }
}`;

// Asks which repository gh uses. A watcher asks once and names that repository in every later
// call, so all its calls are about one repository.
export const findRepository = (runGh: RunGh): Repository => {
  const output = runGh(['api', 'graphql', ...repositoryOfGh, '-f', `query=${repositoryQuery}`]);
  const data = readData(output);
  const repository = readRecord(data, 'repository');
  const owner = readRecord(repository, 'owner');

  return { owner: readString(owner, 'login'), name: readString(repository, 'name') };
};

// A file that the base branch renamed counts under both of its names.
const readFileNames = (file: JsonRecord): string[] => {
  const name = readString(file, 'filename');
  const wasRenamed = file.previous_filename !== undefined;

  return wasRenamed ? [name, readString(file, 'previous_filename')] : [name];
};

// gh exits with a status of its own when GitHub refuses the compare, as it does for a head that
// it no longer knows after a force push. That head stays unknown, so the failure is an answer.
const fetchComparison = (path: string, runGh: RunGh): string | undefined => {
  try {
    return runGh(['api', path]);
  } catch (error) {
    const hasExitStatus = error instanceof GhExitError && error.exitStatus !== null;

    if (!hasExitStatus) {
      throw error;
    }

    return undefined;
  }
};

const readHasLostCommits = (comparison: JsonRecord): boolean => {
  const status = readString(comparison, 'status');
  const hasLostCommits = lostCommitsByStatus.get(status);

  if (hasLostCommits === undefined) {
    throw unexpected('status', 'a status that fyr knows');
  }

  return hasLostCommits;
};

// An answer that cannot be read stays the same on every later run, so it is no answer and no
// failure of the command.
const parseComparison = (output: string): Comparison | undefined => {
  try {
    const comparison = readResponse(output);

    return {
      hasLostCommits: readHasLostCommits(comparison),
      files: readRecordList(comparison, 'files').flatMap(readFileNames),
    };
  } catch {
    return undefined;
  }
};

// Asks GitHub for the files that the commits from the merge base of `base` and `head` up to `head`
// change. GitHub lists at most 300 files, all with the first page of commits, so one commit a
// page keeps the answer small.
const compareHeads = (
  repository: Repository,
  heads: { base: string; head: string },
  runGh: RunGh,
): Comparison | undefined => {
  const { owner, name } = repository;
  const path = `repos/${owner}/${name}/compare/${heads.base}...${heads.head}?per_page=1`;
  const output = fetchComparison(path, runGh);

  return output === undefined ? undefined : parseComparison(output);
};

// Lists the files that the base branch changed between two of its heads. After a rollback or a
// force push the new head lacks commits of the earlier one, and GitHub lists those from the other
// side only.
export const listBaseChanges = (
  repository: Repository,
  earlierHead: string,
  head: string,
  runGh: RunGh,
): BaseChanges => {
  const gained = compareHeads(repository, { base: earlierHead, head }, runGh);

  if (gained === undefined) {
    return { outcome: 'unknown' };
  }

  if (!gained.hasLostCommits) {
    return { outcome: 'listed', files: gained.files };
  }

  const lost = compareHeads(repository, { base: head, head: earlierHead }, runGh);

  if (lost === undefined) {
    return { outcome: 'unknown' };
  }

  return { outcome: 'listed', files: [...new Set([...gained.files, ...lost.files])] };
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
const findBranchPullRequestIn = (repositoryFields: string[], runGh: RunGh): number => {
  const output = runGh([
    'api',
    'graphql',
    ...repositoryFields,
    '-F',
    'branch={branch}',
    '-f',
    `query=${branchQuery}`,
  ]);

  const data = readData(output);
  const repository = readRecord(data, 'repository');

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

// Finds the open pull request of the current branch in the repository that gh uses.
export const findBranchPullRequest = (runGh: RunGh): number =>
  findBranchPullRequestIn(repositoryOfGh, runGh);

// Finds the open pull request of the current branch in the repository that a watcher names.
export const findBranchPullRequestOf = (repository: Repository, runGh: RunGh): number => {
  const repositoryFields = nameRepository(repository);

  return findBranchPullRequestIn(repositoryFields, runGh);
};

// The event types `gh event listen` offers for a pull request. A review comment and a reply in a
// thread each count as a submitted review. None of the types reports a comment in the conversation.
const eventTypes = [
  'com.github.pull_request.review.submitted.v1',
  'com.github.pull_request.state.changed.v1',
  'com.github.pull_request.head.changed.v1',
  'com.github.pull_request.merge_conflict.v1',
  'com.github.pull_request.check_suite.status.changed.v1',
];

const timeoutExitStatus = 8;

// Returns when gh prints the first event. The event only says that something changed, so the
// caller reads the pull request again.
export const listenForEvents = (
  url: string,
  timeoutSeconds: number,
  runGh: RunGh,
): ListenResult => {
  const ghArguments = [
    'event',
    'listen',
    '--resource',
    url,
    '--event',
    eventTypes.join(','),
    '--timeout',
    `${timeoutSeconds}s`,
  ];

  try {
    runGh(ghArguments);

    return { outcome: 'event' };
  } catch (error) {
    const timedOut = error instanceof GhExitError && error.exitStatus === timeoutExitStatus;

    if (timedOut) {
      return { outcome: 'timeout' };
    }

    const message = error instanceof Error ? error.message : String(error);

    return { outcome: 'failed', message };
  }
};
