export interface PullRequestSummary {
  number: number;
  state: 'open' | 'merged' | 'closed';
  author: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  isHeadProtected: boolean;
}

export interface RepositoryState {
  openPullRequests: PullRequestSummary[];
  currentBranch: string;
  defaultBranch: string;
}

// Without a repository state, such as without a current branch, only the given pull requests are
// printed.
export interface StackInput {
  given: PullRequestSummary[];
  repository: RepositoryState | undefined;
}

type StackSource = 'given' | 'current' | 'stack';

interface StackLine {
  pullRequest: PullRequestSummary;
  source: StackSource;
}

export interface StackPlan {
  lines: StackLine[];
  problems: string[];
}

interface WalkState {
  found: Map<number, StackLine>;
  problems: string[];
}

const listNumbers = (pullRequests: PullRequestSummary[]): string => {
  const numbers = pullRequests
    .map((pullRequest) => pullRequest.number)
    .toSorted((left, right) => left - right)
    .map((number) => `#${String(number)}`);

  const last = numbers.pop();

  return `${numbers.join(', ')} and ${String(last)}`;
};

const addProblem = (problems: string[], problem: string): void => {
  if (!problems.includes(problem)) {
    problems.push(problem);
  }
};

const sameHeadProblem = (pullRequests: PullRequestSummary[], head: string): string =>
  `the open pull requests ${listNumbers(pullRequests)} have ${head} as head`;

const addLine = (state: WalkState, pullRequest: PullRequestSummary, source: StackSource): void => {
  if (!state.found.has(pullRequest.number)) {
    state.found.set(pullRequest.number, { pullRequest, source });
  }
};

const findCurrent = (
  repository: RepositoryState,
  problems: string[],
): PullRequestSummary | undefined => {
  const branch = repository.currentBranch;

  const matches = repository.openPullRequests.filter(
    (pullRequest) => !pullRequest.isCrossRepository && pullRequest.headRefName === branch,
  );

  if (matches.length > 1) {
    addProblem(problems, sameHeadProblem(matches, `the current branch ${branch}`));

    return undefined;
  }

  return matches[0];
};

const isLayer = (pullRequest: PullRequestSummary, author: string, defaultBranch: string) => {
  const isOwnBranch = !pullRequest.isCrossRepository && pullRequest.author === author;
  const isOpenBranch = pullRequest.headRefName !== defaultBranch && !pullRequest.isHeadProtected;

  return isOwnBranch && isOpenBranch;
};

// Returns the pull requests it walked, the current one first.
const walkDown = (
  state: WalkState,
  layers: PullRequestSummary[],
  current: PullRequestSummary,
): PullRequestSummary[] => {
  const visited = [current];
  let layer = current;

  for (;;) {
    const base = layer.baseRefName;
    const below = layers.filter((candidate) => candidate.headRefName === base);
    const [next] = below;

    if (next === undefined) {
      return visited;
    }

    if (below.length > 1) {
      addProblem(state.problems, sameHeadProblem(below, base));

      return visited;
    }

    if (visited.includes(next)) {
      const cycle = visited.slice(visited.indexOf(next));

      addProblem(state.problems, `the pull requests ${listNumbers(cycle)} form a cycle`);

      return visited;
    }

    addLine(state, next, 'stack');
    visited.push(next);
    layer = next;
  }
};

const findSameHead = (layers: PullRequestSummary[], layer: PullRequestSummary) =>
  layers.filter((candidate) => candidate.headRefName === layer.headRefName);

// `walked` holds the layers found going down, so the walk up never leaves through one of them.
// Every queued layer has a head no other layer has, so no layer is queued twice.
const walkUp = (
  state: WalkState,
  layers: PullRequestSummary[],
  walked: PullRequestSummary[],
): void => {
  const walkedDown = new Set(walked);
  const queue = walked.slice(0, 1);

  for (let layer = queue.shift(); layer !== undefined; layer = queue.shift()) {
    const head = layer.headRefName;

    const children = layers.filter(
      (candidate) => candidate.baseRefName === head && !walkedDown.has(candidate),
    );

    for (const child of children) {
      const sameHead = findSameHead(layers, child);

      if (sameHead.length > 1) {
        addProblem(state.problems, sameHeadProblem(sameHead, child.headRefName));

        continue;
      }

      addLine(state, child, 'stack');
      queue.push(child);
    }
  }
};

const isParentOf = (parent: StackLine, child: StackLine): boolean => {
  const isSameRepository = !parent.pullRequest.isCrossRepository;

  return isSameRepository && parent.pullRequest.headRefName === child.pullRequest.baseRefName;
};

const hasParentIn = (line: StackLine, lines: StackLine[]): boolean => {
  return lines.some((other) => isParentOf(other, line));
};

const byNumber = (left: StackLine, right: StackLine): number =>
  left.pullRequest.number - right.pullRequest.number;

const findSortCandidates = (remaining: StackLine[]): StackLine[] => {
  const ready = remaining.filter((line) => !hasParentIn(line, remaining));

  return ready.length > 0 ? ready : remaining;
};

// Parents come before children. When only cycles and their children are left, the lowest number
// goes first, so the sort always ends.
const sortLines = (lines: StackLine[]): StackLine[] => {
  const remaining = [...lines];
  const sorted: StackLine[] = [];

  for (;;) {
    const [next] = findSortCandidates(remaining).toSorted(byNumber);

    if (next === undefined) {
      return sorted;
    }

    sorted.push(next);
    remaining.splice(remaining.indexOf(next), 1);
  }
};

const walkFromCurrent = (state: WalkState, repository: RepositoryState): void => {
  const current = findCurrent(repository, state.problems);

  if (current === undefined) {
    return;
  }

  // The current PR may publish without a preview, so its source wins over `given`.
  state.found.set(current.number, { pullRequest: current, source: 'current' });

  const layers = repository.openPullRequests.filter((pullRequest) =>
    isLayer(pullRequest, current.author, repository.defaultBranch),
  );

  if (layers.includes(current)) {
    const walked = walkDown(state, layers, current);

    walkUp(state, layers, walked);
  }
};

export const planStack = (stackInput: StackInput): StackPlan => {
  const state: WalkState = { found: new Map(), problems: [] };

  for (const pullRequest of stackInput.given) {
    addLine(state, pullRequest, 'given');
  }

  if (stackInput.repository !== undefined) {
    walkFromCurrent(state, stackInput.repository);
  }

  return { lines: sortLines([...state.found.values()]), problems: state.problems };
};

const describeLine = (line: StackLine): string => {
  const { pullRequest } = line;
  const branches = `base=${pullRequest.baseRefName} head=${pullRequest.headRefName}`;

  return `PR: ${pullRequest.state} ${String(pullRequest.number)} ${line.source} ${branches} oid=${pullRequest.headRefOid}\n`;
};

export const describeStack = (plan: StackPlan): string => plan.lines.map(describeLine).join('');
