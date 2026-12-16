import { Effect } from 'effect';

import type { Git, GitCommandError } from '../../git.ts';
import { readBranches, readOpenHeads } from '../gh/gh.ts';
import type { Branches, BranchPullRequest, Gh, GhCommandError, GhResponseError } from '../gh/gh.ts';
import { digestApprovedState } from './digest.ts';
import {
  checkParsedPushRemote,
  describeAddress,
  findParsedPushOwner,
  findPushRemote,
  parsePushUrls,
  readDigitBranches,
  readParsedPushAddresses,
  readPushUrls,
} from './git.ts';
import type { ParsedPushUrls, PushRemote } from './git.ts';
import { checkStackTools } from './tools.ts';

export { findFetchRemotes } from './git.ts';
export type { ParsedPushUrls } from './git.ts';

export interface ParentReport {
  head: string;
  base: string;
  // The remote that `git push` picks for the head, which the push must name, unless it picks none.
  remote: string | undefined;
  // The owner of the repository that the remote pushes to, which `gh pr create --head` names.
  remoteOwner: string | undefined;
  pullRequest: BranchPullRequest | undefined;
  parent: BranchPullRequest | undefined;
  link: string | undefined;
  digest: string;
  problems: string[];
}

export type ParentResult =
  // `pushUrls` are those that the digest of the report covers. A URL may hold a token, so no output
  // prints them.
  | { outcome: 'checked'; report: ParentReport; pushUrls: ParsedPushUrls }
  | { outcome: 'noStackTools'; problem: string };

interface ReportPlace {
  head: string;
  base: string;
  remote: string | undefined;
  remoteOwner: string | undefined;
  pushUrls: ParsedPushUrls;
  pushProblems: string[];
}

type ReportChanges = Partial<Pick<ParentReport, 'pullRequest' | 'parent' | 'link' | 'problems'>>;

interface LinkInput {
  head: string;
  remote: string | undefined;
  pushUrls: ParsedPushUrls;
  branches: Branches;
  pullRequest: BranchPullRequest | undefined;
  parent: BranchPullRequest;
}

type ParentError = GhCommandError | GhResponseError | GitCommandError;

// The caller puts the number of the pull request it creates in place of this word.
const newPullRequestPlaceholder = '<pr>';

const listNumbers = (pullRequests: BranchPullRequest[]): string =>
  pullRequests
    .map((pullRequest) => pullRequest.number)
    .toSorted((left, right) => left - right)
    .map((number) => `#${String(number)}`)
    .join(' and ');

const unclearProblem = (pullRequests: BranchPullRequest[], branch: string, what: string) =>
  `the open pull requests ${listNumbers(pullRequests)} both have ${branch} as head, so ${what} is unclear`;

const plainWordPattern = /^[\w./-]+$/u;

export const quoteForShell = (word: string): string =>
  plainWordPattern.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;

// With a stack number, `gh stack link` adds the pull request on top of that stack and keeps every
// base below. A link of pull request numbers alone would have to list every pull request already in
// the stack.
const describeLink = (parent: BranchPullRequest, pullRequest: BranchPullRequest | undefined) => {
  const child = pullRequest === undefined ? newPullRequestPlaceholder : String(pullRequest.number);

  if (parent.stack !== undefined) {
    return `gh stack link ${String(parent.stack.number)} ${child}`;
  }

  const base = quoteForShell(parent.baseRefName);

  return `gh stack link --base ${base} ${String(parent.number)} ${child}`;
};

const describeRefusals = (pullRequest: BranchPullRequest, name: string): string[] => {
  const refusals: string[] = [];

  if (pullRequest.hasAutoMerge) {
    refusals.push(`${name} has auto-merge on, and gh stack link refuses it`);
  }

  if (pullRequest.isInMergeQueue) {
    refusals.push(`${name} is in a merge queue, and gh stack link refuses it`);
  }

  return refusals;
};

// The pull request below a parent in no stack. The default branch is never the head of one.
const findPullRequestBelow = Effect.fn('findPullRequestBelow')(function* (
  parent: BranchPullRequest,
  branches: Branches,
): Effect.fn.Return<number | undefined, GhCommandError | GhResponseError, Gh> {
  if (parent.baseRefName === branches.defaultBranch) {
    return undefined;
  }

  const [below] = yield* readOpenHeads(parent.baseRefName);

  return below;
});

// A parent in no stack joins the new stack as its bottom, so `gh stack link` checks it as it checks
// the new pull request.
const checkUnstackedParent = Effect.fn('checkUnstackedParent')(function* (
  parent: BranchPullRequest,
  branches: Branches,
): Effect.fn.Return<string[], GhCommandError | GhResponseError, Gh> {
  const name = `the parent #${String(parent.number)}`;
  const problems = describeRefusals(parent, name);
  const below = yield* findPullRequestBelow(parent, branches);

  if (below !== undefined) {
    problems.push(
      `${name} is in no stack, but its base ${parent.baseRefName} is the head of ` +
        `#${String(below)}; link #${String(parent.number)} into a stack first`,
    );
  }

  return problems;
});

const checkParentPlace = Effect.fn('checkParentPlace')(function* (
  parent: BranchPullRequest,
  branches: Branches,
): Effect.fn.Return<string[], GhCommandError | GhResponseError, Gh> {
  const { stack } = parent;

  if (stack === undefined) {
    return yield* checkUnstackedParent(parent, branches);
  }

  if (stack.position < stack.size) {
    return [
      `the parent #${String(parent.number)} is at position ${String(stack.position)} of ` +
        `${String(stack.size)} in stack ${String(stack.number)}, not at the top`,
    ];
  }

  return [];
});

const checkDigitBranches: Effect.Effect<string[], GitCommandError, Git> = Effect.gen(function* () {
  const branches = yield* readDigitBranches;

  if (branches.length === 0) {
    return [];
  }

  return [
    `local branches named only with digits: ${branches.join(', ')}; gh stack link pushes a ` +
      'branch that an argument names',
  ];
});

const checkLink = Effect.fn('checkLink')(function* (
  input: LinkInput,
): Effect.fn.Return<string[], ParentError, Gh | Git> {
  const { pullRequest, parent } = input;

  const pullRequestRefusals =
    pullRequest === undefined
      ? []
      : describeRefusals(pullRequest, `#${String(pullRequest.number)}`);

  const pushProblem =
    input.remote === undefined
      ? undefined
      : checkParsedPushRemote(input.head, input.remote, input.pushUrls, input.branches.repository);

  const parentPlaceProblems = yield* checkParentPlace(parent, input.branches);
  const digitBranchProblems = yield* checkDigitBranches;

  return [
    ...parentPlaceProblems,
    ...digitBranchProblems,
    ...pullRequestRefusals,
    ...(pushProblem === undefined ? [] : [pushProblem]),
  ];
});

const checkStackedPullRequest = (
  pullRequest: BranchPullRequest,
  base: string,
  parent: BranchPullRequest | undefined,
): string[] => {
  const { stack } = pullRequest;

  if (stack === undefined) {
    return [];
  }

  const name = `#${String(pullRequest.number)}`;
  const stackName = `stack ${String(stack.number)}`;
  const problems: string[] = [];

  if (pullRequest.baseRefName !== base) {
    problems.push(
      `${name} is in ${stackName}, and its base would change from ${pullRequest.baseRefName} to ` +
        `${base}; change a stacked base with gh stack`,
    );
  }

  const isInParentStack = parent?.stack?.number === stack.number;

  if (parent !== undefined && !isInParentStack) {
    problems.push(
      `${name} is in ${stackName}, not in the stack of the parent #${String(parent.number)}`,
    );
  }

  return problems;
};

const describePushProblems = (
  head: string,
  pushRemote: PushRemote,
  remoteOwner: string | undefined,
  host: string,
): string[] => {
  if (pushRemote.outcome === 'unusable') {
    return [pushRemote.problem];
  }

  if (remoteOwner === undefined) {
    return [
      `${head} pushes to the remote '${pushRemote.name}', whose push URLs name no single ` +
        `repository on ${host}`,
    ];
  }

  return [];
};

const readPlace = Effect.fn('readPlace')(function* (
  head: string,
  base: string,
  host: string,
): Effect.fn.Return<ReportPlace, GitCommandError, Git> {
  const pushRemote = yield* findPushRemote(head);
  const remote = pushRemote.outcome === 'named' ? pushRemote.name : undefined;
  const rawPushUrls = remote === undefined ? undefined : yield* readPushUrls(remote);
  const pushUrls = parsePushUrls(rawPushUrls);
  const remoteOwner = findParsedPushOwner(pushUrls, host);
  const pushProblems = describePushProblems(head, pushRemote, remoteOwner, host);

  return { head, base, remote, remoteOwner, pushUrls, pushProblems };
});

const report = (place: ReportPlace, changes: ReportChanges): ParentResult => {
  const { head, base, remote, remoteOwner, pushUrls, pushProblems } = place;
  const { pullRequest, parent, link, problems = [] } = changes;
  const digest = digestApprovedState({ remote, pushUrls: pushUrls.raw ?? [], pullRequest, parent });

  return {
    outcome: 'checked',
    pushUrls,
    report: {
      head,
      base,
      remote,
      remoteOwner,
      pullRequest,
      parent,
      link,
      digest,
      problems: [...pushProblems, ...problems],
    },
  };
};

// A missing stack tool stops alone only when nothing else stops, so the owner sees every stop.
const checkWithParent = Effect.fn('checkWithParent')(function* (
  place: ReportPlace,
  input: LinkInput,
  stackProblems: string[],
): Effect.fn.Return<ParentResult, ParentError, Gh | Git> {
  const { pullRequest, parent } = input;

  const isInParentStack =
    pullRequest?.stack !== undefined && pullRequest.stack.number === parent.stack?.number;

  // A pull request in another stack than the parent's must leave it and be linked, so the stops of a
  // link apply to it too.
  const linkProblems = isInParentStack ? [] : yield* checkLink(input);
  const problems = [...stackProblems, ...linkProblems];
  const toolProblem = yield* checkStackTools;
  const isOnlyToolProblem = problems.length === 0 && place.pushProblems.length === 0;

  if (toolProblem !== undefined && isOnlyToolProblem) {
    return { outcome: 'noStackTools', problem: toolProblem };
  }

  if (toolProblem !== undefined) {
    problems.push(toolProblem);
  }

  const link = pullRequest?.stack === undefined ? describeLink(parent, pullRequest) : undefined;

  return report(place, { pullRequest, parent, link, problems });
});

// The pull request of a branch has its head in this repository, or in a repository that the branch
// pushes to on the same host, as a fork does. A pull request from any other fork only shares the
// branch name.
const findBranchPullRequests = (
  branches: Branches,
  pushAddresses: string[],
): BranchPullRequest[] => {
  const { repository } = branches;
  const addresses = new Set([describeAddress(repository), ...pushAddresses]);

  return branches.pullRequests.filter(
    ({ headRepository }) =>
      headRepository !== undefined &&
      addresses.has(`${repository.host}/${headRepository}`.toLowerCase()),
  );
};

// Reads only what GitHub and the local repository say now, and writes nothing. Running it again
// right before a write and comparing the reports shows what changed since a preview.
export const checkParent = Effect.fn('checkParent')(function* (
  head: string,
  base: string,
): Effect.fn.Return<ParentResult, ParentError, Gh | Git> {
  const branches = yield* readBranches(head, base);
  const place = yield* readPlace(head, base, branches.repository.host);
  const { remote, pushUrls } = place;
  const pushAddresses = readParsedPushAddresses(pushUrls);
  const pullRequests = findBranchPullRequests(branches, pushAddresses);
  const [pullRequest, otherPullRequest] = pullRequests;

  if (otherPullRequest !== undefined) {
    return report(place, {
      problems: [unclearProblem(pullRequests, head, 'this pull request')],
    });
  }

  const { parents } = branches;
  const [parent, otherParent] = parents;
  const isParentUnclear = otherParent !== undefined;
  const knownParent = isParentUnclear ? undefined : parent;

  const stackProblems =
    pullRequest === undefined ? [] : checkStackedPullRequest(pullRequest, base, knownParent);

  if (isParentUnclear) {
    return report(place, {
      pullRequest,
      problems: [unclearProblem(parents, base, 'the parent'), ...stackProblems],
    });
  }

  if (parent === undefined) {
    return report(place, { pullRequest, problems: stackProblems });
  }

  return yield* checkWithParent(
    place,
    { head, remote, pushUrls, branches, pullRequest, parent },
    stackProblems,
  );
});

const changedProblem =
  'the parent, a stack or the remote changed since the checked output; check again';

// Compares a report with the digest of the first output.
export const compareWithApproved = (checked: ParentReport, approvedDigest: string): ParentReport =>
  checked.digest === approvedDigest
    ? checked
    : { ...checked, problems: [...checked.problems, changedProblem] };
