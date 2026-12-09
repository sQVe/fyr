import type { RunGit } from '../../git.ts';
import type { RunGh } from '../gh/gh.ts';
import { digestApprovedState } from './digest.ts';
import {
  checkPushRemote,
  describeAddress,
  findPushOwner,
  findPushRemote,
  readDigitBranches,
  readPushAddresses,
  readPushUrls,
} from './git.ts';
import type { PushRemote } from './git.ts';
import { readBranches, readOpenHeads } from './reads.ts';
import type { BranchPullRequest, Branches } from './reads.ts';
import { checkStackTools } from './tools.ts';

export type { BranchPullRequest } from './reads.ts';

export interface ParentEffects {
  runGh: RunGh;
  runGit: RunGit;
}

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
  | { outcome: 'checked'; report: ParentReport }
  | { outcome: 'noStackTools'; problem: string };

interface ReportPlace {
  head: string;
  base: string;
  remote: string | undefined;
  remoteOwner: string | undefined;
  pushUrls: string[];
  pushProblems: string[];
}

type ReportChanges = Partial<Pick<ParentReport, 'pullRequest' | 'parent' | 'link' | 'problems'>>;

interface LinkInput {
  head: string;
  remote: string | undefined;
  branches: Branches;
  pullRequest: BranchPullRequest | undefined;
  parent: BranchPullRequest;
}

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
const findPullRequestBelow = (parent: BranchPullRequest, branches: Branches, runGh: RunGh) => {
  if (parent.baseRefName === branches.defaultBranch) {
    return undefined;
  }

  const [below] = readOpenHeads(parent.baseRefName, runGh);

  return below;
};

// A parent in no stack joins the new stack as its bottom, so `gh stack link` checks it as it checks
// the new pull request.
const checkUnstackedParent = (
  parent: BranchPullRequest,
  branches: Branches,
  runGh: RunGh,
): string[] => {
  const name = `the parent #${String(parent.number)}`;
  const problems = describeRefusals(parent, name);
  const below = findPullRequestBelow(parent, branches, runGh);

  if (below !== undefined) {
    problems.push(
      `${name} is in no stack, but its base ${parent.baseRefName} is the head of ` +
        `#${String(below)}; link #${String(parent.number)} into a stack first`,
    );
  }

  return problems;
};

const checkParentPlace = (parent: BranchPullRequest, branches: Branches, runGh: RunGh) => {
  const { stack } = parent;

  if (stack === undefined) {
    return checkUnstackedParent(parent, branches, runGh);
  }

  if (stack.position < stack.size) {
    return [
      `the parent #${String(parent.number)} is at position ${String(stack.position)} of ` +
        `${String(stack.size)} in stack ${String(stack.number)}, not at the top`,
    ];
  }

  return [];
};

const checkDigitBranches = (runGit: RunGit): string[] => {
  const branches = readDigitBranches(runGit);

  if (branches.length === 0) {
    return [];
  }

  return [
    `local branches named only with digits: ${branches.join(', ')}; gh stack link pushes a ` +
      'branch that an argument names',
  ];
};

const checkLink = (input: LinkInput, effects: ParentEffects): string[] => {
  const { pullRequest, parent } = input;

  const pullRequestRefusals =
    pullRequest === undefined
      ? []
      : describeRefusals(pullRequest, `#${String(pullRequest.number)}`);

  const pushProblem =
    input.remote === undefined
      ? undefined
      : checkPushRemote(input.head, input.remote, input.branches.repository, effects.runGit);

  return [
    ...checkParentPlace(parent, input.branches, effects.runGh),
    ...checkDigitBranches(effects.runGit),
    ...pullRequestRefusals,
    ...(pushProblem === undefined ? [] : [pushProblem]),
  ];
};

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

const readPlace = (head: string, base: string, host: string, runGit: RunGit): ReportPlace => {
  const pushRemote = findPushRemote(head, runGit);
  const remote = pushRemote.outcome === 'named' ? pushRemote.name : undefined;
  const pushUrls = remote === undefined ? [] : (readPushUrls(remote, runGit) ?? []);
  const remoteOwner = findPushOwner(pushUrls, host);
  const pushProblems = describePushProblems(head, pushRemote, remoteOwner, host);

  return { head, base, remote, remoteOwner, pushUrls, pushProblems };
};

const report = (place: ReportPlace, changes: ReportChanges): ParentResult => {
  const { head, base, remote, remoteOwner, pushUrls, pushProblems } = place;
  const { pullRequest, parent, link, problems = [] } = changes;
  const digest = digestApprovedState({ remote, pushUrls, pullRequest, parent });

  return {
    outcome: 'checked',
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
const checkWithParent = (
  place: ReportPlace,
  input: LinkInput,
  stackProblems: string[],
  effects: ParentEffects,
): ParentResult => {
  const { pullRequest, parent } = input;

  const isInParentStack =
    pullRequest?.stack !== undefined && pullRequest.stack.number === parent.stack?.number;

  // A pull request in another stack than the parent's must leave it and be linked, so the stops of a
  // link apply to it too.
  const linkProblems = isInParentStack ? [] : checkLink(input, effects);
  const problems = [...stackProblems, ...linkProblems];
  const toolProblem = checkStackTools(effects.runGh);
  const isOnlyToolProblem = problems.length === 0 && place.pushProblems.length === 0;

  if (toolProblem !== undefined && isOnlyToolProblem) {
    return { outcome: 'noStackTools', problem: toolProblem };
  }

  if (toolProblem !== undefined) {
    problems.push(toolProblem);
  }

  const link = pullRequest?.stack === undefined ? describeLink(parent, pullRequest) : undefined;

  return report(place, { pullRequest, parent, link, problems });
};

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
export const checkParent = (head: string, base: string, effects: ParentEffects): ParentResult => {
  const branches = readBranches(head, base, effects.runGh);
  const place = readPlace(head, base, branches.repository.host, effects.runGit);
  const { remote } = place;
  const pushAddresses = readPushAddresses(place.pushUrls);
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

  return checkWithParent(
    place,
    { head, remote, branches, pullRequest, parent },
    stackProblems,
    effects,
  );
};

const changedProblem =
  'the parent, a stack or the remote changed since the approved output; preview again';

// Compares a report with the digest of the output that the owner approved.
export const compareWithApproved = (checked: ParentReport, approvedDigest: string): ParentReport =>
  checked.digest === approvedDigest
    ? checked
    : { ...checked, problems: [...checked.problems, changedProblem] };
