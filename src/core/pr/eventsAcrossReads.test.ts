import { describe, expect, test } from 'vitest';

import { readyFacts } from '../../../tests/pullRequestFacts.ts';
import {
  findBaseMoveToCompare,
  listEvents,
  reportRead,
  takeNextSnapshot,
  takeSnapshot,
  takeStartSnapshot,
} from './events.ts';
import type { ReadReport, Snapshot } from './events.ts';
import type { Activity, BaseChanges, BotReview, CheckState, PullRequestFacts } from './gh/gh.ts';
import { listCountedChecks } from './status.ts';
import type { CheckRow } from './status.ts';

type Random = () => number;

type Check = PullRequestFacts['checks'][number];

interface SubmittedBotReview {
  id: string;
  login: string;
  head: string;
}

// What a model of the watcher keeps between two reads: the facts of the read before, and the
// reviews of its head that count as shown.
interface ModelWatcher {
  earlier: PullRequestFacts;
  shownReviewIds: string[];
}

// A watcher before one of its reads, and the model of it.
interface Watcher {
  snapshot: Snapshot;
  model: ModelWatcher;
}

// Each seed makes one run of reads, so a failure names the seed that repeats it.
const seeds = Array.from({ length: 300 }, (_, index) => index + 1);

const heads = ['head-a', 'head-b', 'head-c'];
const checkNames = ['Build', 'Lint', 'Docs'];
const checkStates: CheckState[] = ['passed', 'failed', 'pending', 'skipped', 'neutral'];
const botLogins = ['copilot-pull-request-reviewer', 'github-actions'];
const mergeStates = ['CLEAN', 'BEHIND', 'DIRTY', 'BLOCKED', 'UNKNOWN'];
const states: PullRequestFacts['state'][] = ['open', 'open', 'open', 'merged', 'closed'];
const activityKinds: Activity['kind'][] = ['comment', 'review', 'reply'];
const reviewStates = ['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED'];
const finishedStates = new Set(['passed', 'failed', 'skipped', 'neutral']);
const fileNames = ['src/a.ts', 'src/b.ts', 'src/c.ts'];

const baseHeads = ['base-a', 'base-b', 'base-c'];

// The apps whose runs report one check name in a read: no app, one app, two apps, or one app with
// two runs.
const appsOfName: (number | undefined)[][] = [[undefined], [1], [1, 2], [1, 1]];

// The files that the base branch changed between two of its heads. GitHub cannot say what
// changed on the way to `base-c`.
const filesBetweenBaseHeads = new Map([
  ['base-a...base-b', ['src/a.ts', 'src/b.ts', 'package.json']],
  ['base-b...base-a', ['src/c.ts']],
  ['base-c...base-a', []],
  ['base-c...base-b', ['src/b.ts']],
]);

const listBaseChanges = (earlierHead: string, baseHead: string): BaseChanges => {
  const files = filesBetweenBaseHeads.get(`${earlierHead}...${baseHead}`);

  return files === undefined ? { outcome: 'unknown' } : { outcome: 'listed', files };
};

// Lists the files of a move of the base branch, as a watcher asks gh for them.
const listChangesForRead = (snapshot: Snapshot, facts: PullRequestFacts): BaseChanges => {
  const move = findBaseMoveToCompare(snapshot, facts);

  return move === undefined ? { outcome: 'unknown' } : listBaseChanges(move.earlierHead, move.head);
};

const describeBaseMove = (earlier: PullRequestFacts, facts: PullRequestFacts): string[] => {
  const earlierHead = earlier.baseHead;
  const baseHead = facts.baseHead;
  const knowsHeads = earlierHead !== undefined && baseHead !== undefined;

  if (!knowsHeads || earlierHead === baseHead || facts.state !== 'open') {
    return [];
  }

  const changes = listBaseChanges(earlierHead, baseHead);
  const { changedFiles } = facts;

  if (changedFiles === undefined || changes.outcome === 'unknown') {
    return ['Base: moved'];
  }

  const touchedCount = changedFiles.filter((path) => changes.files.includes(path)).length;

  return touchedCount > 0 ? [`Base: moved, touches ${touchedCount} files`] : [];
};

// The mulberry32 generator: the same seed gives the same numbers on every run.
const makeRandom = (seed: number): Random => {
  let state = seed;

  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;

    let mixed = Math.imul(state ^ (state >>> 15), state | 1);

    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const pick = <Item>(random: Random, items: readonly Item[]): Item => {
  const item = items[Math.floor(random() * items.length)];

  if (item === undefined) {
    throw new Error('pick needs at least one item');
  }

  return item;
};

// A read knows no base head when the base branch is gone.
const pickBaseHead = (random: Random): string | undefined =>
  random() < 0.2 ? undefined : pick(random, baseHeads);

// A read knows no files when GitHub has no list of them.
const pickChangedFiles = (random: Random): string[] | undefined =>
  random() < 0.15 ? undefined : fileNames.filter(() => random() < 0.5);

const makeCheck = (random: Random, name: string, appId: number | undefined): Check => {
  const check = { name, state: pick(random, checkStates), isRequired: random() < 0.5 };

  return appId === undefined ? check : { ...check, appId };
};

const makeChecks = (random: Random): Check[] => {
  const reportedNames = checkNames.filter(() => random() < 0.8);

  return reportedNames.flatMap((name) =>
    pick(random, appsOfName).map((appId) => makeCheck(random, name, appId)),
  );
};

const makeActivity = (random: Random, id: string): Activity => {
  const kind = pick(random, activityKinds);
  const login = pick(random, ['alice', 'bob']);

  return kind === 'review'
    ? { kind, id, login, state: pick(random, reviewStates) }
    : { kind, id, login };
};

const describeActivity = (entry: Activity): string => {
  if (entry.kind === 'review') {
    return `Review: ${entry.state} ${entry.login}`;
  }

  return entry.kind === 'comment' ? `Comment: ${entry.login}` : `Reply: ${entry.login}`;
};

// What a read finds of one bot: nothing before its first review, `pending` while it is asked, and
// otherwise whether one of its reviews is of the head.
const describeBot = (
  random: Random,
  login: string,
  head: string,
  submitted: SubmittedBotReview[],
): BotReview[] => {
  const ownReviews = submitted.filter((review) => review.login === login);
  const reviewsOfHead = ownReviews.filter((review) => review.head === head);
  const reviewIdsOnHead = reviewsOfHead.map((review) => review.id);

  if (random() < 0.3) {
    return [{ login, state: 'pending', reviewIdsOnHead }];
  }

  if (ownReviews.length === 0) {
    return [];
  }

  return [
    { login, state: reviewsOfHead.length > 0 ? 'this-head' : 'earlier-head', reviewIdsOnHead },
  ];
};

// Makes the facts of the next read. Everything may change at once, but a comment, review or reply
// stays once it exists, as on GitHub. So does a bot review, which `submitted` collects.
const makeNextFacts = (
  random: Random,
  earlier: PullRequestFacts,
  submitted: SubmittedBotReview[],
): PullRequestFacts => {
  const newCount = Math.floor(random() * 3);
  const firstNewIndex = earlier.activityByOthers.length;
  const head = random() < 0.6 ? earlier.head : pick(random, heads);

  const newActivity = Array.from({ length: newCount }, (_, index) =>
    makeActivity(random, `entry-${firstNewIndex + index}`),
  );

  for (const login of botLogins) {
    if (random() < 0.3) {
      submitted.push({ id: `bot-review-${submitted.length}`, login, head });
    }
  }

  return {
    ...readyFacts,
    head,
    baseHead: random() < 0.6 ? earlier.baseHead : pickBaseHead(random),
    changedFiles: pickChangedFiles(random),
    state: pick(random, states),
    mergeState: pick(random, mergeStates),
    requiresUpToDateBranch: random() < 0.5,
    checks: makeChecks(random),
    missingCheckNames: random() < 0.2 ? ['Audit'] : [],
    botReviews: botLogins.flatMap((login) => describeBot(random, login, head, submitted)),
    activityByOthers: [...earlier.activityByOthers, ...newActivity],
  };
};

const makeReads = (seed: number): PullRequestFacts[] => {
  const random = makeRandom(seed);
  const submitted: SubmittedBotReview[] = [];
  const reads = [makeNextFacts(random, { ...readyFacts, head: pick(random, heads) }, submitted)];
  const count = 2 + Math.floor(random() * 6);

  while (reads.length < count) {
    reads.push(makeNextFacts(random, reads.at(-1) ?? readyFacts, submitted));
  }

  return reads;
};

const isActivityLine = (line: string): boolean => /^(?:Comment|Review|Reply): /u.test(line);

// A line of a failed check, a conflict or an update that a rule wants.
const isProblemLine = (line: string, facts: PullRequestFacts): boolean => {
  const isBehind = line === 'Merge state: BEHIND';
  const needsUpdate = isBehind && facts.requiresUpToDateBranch;

  const failedName = line.startsWith('Check: failed ')
    ? line.slice('Check: failed '.length)
    : undefined;

  const isFailedRequiredCheck = facts.checks.some(
    (check) => check.isRequired && check.state === 'failed' && check.name === failedName,
  );

  const isFailureOrConflict = isFailedRequiredCheck || line === 'Merge state: DIRTY';

  return isFailureOrConflict || needsUpdate;
};

const listFinishedCheckLines = (facts: PullRequestFacts): string[] =>
  listCountedChecks(facts)
    .filter((row) => finishedStates.has(row.state))
    .map((row) => `Check: ${row.state} ${row.name}`);

const nameResult = (row: CheckRow): string =>
  JSON.stringify([row.name, row.appId ?? null, row.state]);

// One line for each finished result of a name and an app among `rows` that `knownResults` lacks,
// sorted as text. Runs that share a name, an app and a result share a line.
const listResultLines = (rows: CheckRow[], knownResults: string[] = []): string[] => {
  const linesByResult = new Map<string, string>();

  for (const row of rows) {
    const isNew = finishedStates.has(row.state) && !knownResults.includes(nameResult(row));

    if (isNew) {
      linesByResult.set(nameResult(row), `Check: ${row.state} ${row.name}`);
    }
  }

  return [...linesByResult.values()].toSorted();
};

// What a watcher prints when it reads each of `reads` in turn, after a first read of `reads[0]`.
const watch = (reads: PullRequestFacts[]): string[][] => {
  let snapshot = takeSnapshot(reads[0] ?? readyFacts);

  return reads.slice(1).map((facts) => {
    const events = listEvents(snapshot, facts, listChangesForRead(snapshot, facts));

    snapshot = takeNextSnapshot(snapshot, facts);

    return events;
  });
};

const listNewActivity = (earlier: PullRequestFacts, facts: PullRequestFacts): Activity[] => {
  const earlierIds = new Set(earlier.activityByOthers.map((entry) => entry.id));

  return facts.activityByOthers.filter((entry) => !earlierIds.has(entry.id));
};

// A new entry justifies one line, so a line is true only as often as new entries read as it.
const isTrueOfActivity = (line: string, lines: string[], newActivity: Activity[]): boolean => {
  const printedCount = lines.filter((printed) => printed === line).length;
  const newCount = newActivity.filter((entry) => describeActivity(entry) === line).length;

  return printedCount <= newCount;
};

const isTrueOf = (
  line: string,
  lines: string[],
  earlier: PullRequestFacts,
  facts: PullRequestFacts,
): boolean => {
  const botsOnHead = facts.botReviews.filter((review) => review.state === 'this-head');
  const rows = listCountedChecks(facts);

  if (line.startsWith('Head: ')) {
    return line === `Head: ${facts.head}` && earlier.head !== facts.head;
  }

  if (line === 'Checks: finished') {
    return rows.length > 0 && rows.every((row) => finishedStates.has(row.state));
  }

  if (line.startsWith('Check: ')) {
    return listFinishedCheckLines(facts).includes(line);
  }

  if (line.startsWith('Bot review: ')) {
    return botsOnHead.some((review) => line === `Bot review: this-head ${review.login}`);
  }

  if (line.startsWith('Base: ')) {
    return /^Base: moved(?:, touches [1-9]\d* files)?$/u.test(line) && facts.state === 'open';
  }

  if (line.startsWith('Merge state: ')) {
    return line === `Merge state: ${facts.mergeState}`;
  }

  if (line.startsWith('State: ')) {
    return line === `State: ${facts.state}`;
  }

  return isTrueOfActivity(line, lines, listNewActivity(earlier, facts));
};

const when = (holds: boolean, line: string): string[] => (holds ? [line] : []);

const allFinished = (rows: CheckRow[]): boolean =>
  rows.length > 0 && rows.every((row) => finishedStates.has(row.state));

const hasMergeProblem = (facts: PullRequestFacts): boolean => {
  const needsUpdate = facts.mergeState === 'BEHIND' && facts.requiresUpToDateBranch;

  return facts.mergeState === 'DIRTY' || needsUpdate;
};

// A first watcher has read nothing before, so its model starts from the read itself, as of a pull
// request that is open.
const startModel = (facts: PullRequestFacts): ModelWatcher => ({
  earlier: { ...facts, state: 'open' },
  shownReviewIds: facts.botReviews.flatMap((review) => review.reviewIdsOnHead),
});

const listShownReviewIds = (watcher: ModelWatcher, facts: PullRequestFacts): string[] =>
  watcher.earlier.head === facts.head ? watcher.shownReviewIds : [];

const listFinishedReviews = (facts: PullRequestFacts): BotReview[] =>
  facts.botReviews.filter((review) => review.state === 'this-head');

const stepModel = (watcher: ModelWatcher, facts: PullRequestFacts): ModelWatcher => {
  const finishedIds = listFinishedReviews(facts).flatMap((review) => review.reviewIdsOnHead);

  return {
    earlier: facts,
    shownReviewIds: [...listShownReviewIds(watcher, facts), ...finishedIds],
  };
};

// The checks of the read before count only on the head that they ran on.
const listEarlierRows = (watcher: ModelWatcher, facts: PullRequestFacts): CheckRow[] =>
  watcher.earlier.head === facts.head ? listCountedChecks(watcher.earlier) : [];

const modelBotLines = (watcher: ModelWatcher, facts: PullRequestFacts): string[] => {
  const shownReviewIds = listShownReviewIds(watcher, facts);

  const lines = listFinishedReviews(facts).flatMap((review) => {
    const newIds = review.reviewIdsOnHead.filter((id) => !shownReviewIds.includes(id));

    return newIds.map(() => `Bot review: this-head ${review.login}`);
  });

  return lines.toSorted();
};

const namesMergeState = (watcher: ModelWatcher, facts: PullRequestFacts): boolean => {
  const changed = watcher.earlier.mergeState !== facts.mergeState;

  return changed && ['BEHIND', 'DIRTY'].includes(facts.mergeState);
};

// The events that the model expects of a read: what its facts show and the facts of the read
// before did not.
const modelEvents = (watcher: ModelWatcher, facts: PullRequestFacts): string[] => {
  const { earlier } = watcher;
  const rows = listCountedChecks(facts);
  const earlierRows = listEarlierRows(watcher, facts);
  const finishedNow = allFinished(rows) && !allFinished(earlierRows);
  const ended = facts.state !== 'open' && earlier.state !== facts.state;

  return [
    ...when(earlier.head !== facts.head, `Head: ${facts.head}`),
    ...listResultLines(rows, earlierRows.map(nameResult)),
    ...when(finishedNow, 'Checks: finished'),
    ...modelBotLines(watcher, facts),
    ...listNewActivity(earlier, facts).map(describeActivity),
    ...describeBaseMove(earlier, facts),
    ...when(namesMergeState(watcher, facts), `Merge state: ${facts.mergeState}`),
    ...when(ended, `State: ${facts.state}`),
  ];
};

// The problems of an open pull request that the model expects after the events of a read: each
// failed result that the read before showed too, and a merge state that did not change.
const modelLastingProblems = (watcher: ModelWatcher, facts: PullRequestFacts): string[] => {
  if (facts.state !== 'open') {
    return [];
  }

  const earlierRows = listEarlierRows(watcher, facts);
  const earlierResults = new Set(earlierRows.map(nameResult));
  const failedRows = facts.checks.filter((row) => row.isRequired && row.state === 'failed');
  const lastingRows = failedRows.filter((row) => earlierResults.has(nameResult(row)));
  const mergeStateLasts = hasMergeProblem(facts) && !namesMergeState(watcher, facts);

  return [
    ...listResultLines(lastingRows),
    ...when(mergeStateLasts, `Merge state: ${facts.mergeState}`),
  ];
};

const modelNeedsAction = (watcher: ModelWatcher, facts: PullRequestFacts): boolean => {
  const hasFailedRequiredCheck = facts.checks.some(
    (check) => check.isRequired && check.state === 'failed',
  );

  const hasNewActivity = listNewActivity(watcher.earlier, facts).length > 0;
  const hasCause = hasFailedRequiredCheck || hasMergeProblem(facts) || hasNewActivity;

  return facts.state === 'open' && hasCause;
};

const modelRead = (watcher: ModelWatcher, facts: PullRequestFacts): ReadReport => {
  const events = modelEvents(watcher, facts);

  return {
    lines: [...events, ...modelLastingProblems(watcher, facts)],
    hasEvents: events.length > 0,
    needsAction: modelNeedsAction(watcher, facts),
  };
};

// A first watcher before each of `reads`, which it reads in turn from the first one on.
const followFirstWatcher = (reads: PullRequestFacts[]): Watcher[] => {
  const first = reads[0] ?? readyFacts;
  let watcher: Watcher = { snapshot: takeStartSnapshot(first), model: startModel(first) };

  return reads.map((facts) => {
    const before = watcher;

    watcher = {
      snapshot: takeNextSnapshot(before.snapshot, facts),
      model: stepModel(before.model, facts),
    };

    return before;
  });
};

describe('listEvents across reads', () => {
  test('reports nothing when a read finds what the read before it found', () => {
    for (const seed of seeds) {
      for (const facts of makeReads(seed)) {
        const snapshot = takeSnapshot(facts);
        const events = listEvents(snapshot, facts, listChangesForRead(snapshot, facts));

        expect(events, `seed ${seed}`).toEqual([]);
      }
    }
  });

  test('reports only what is true of the read', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, lines] of watch(reads).entries()) {
        const earlier = reads[index] ?? readyFacts;
        const facts = reads[index + 1] ?? readyFacts;
        const untrue = lines.filter((line) => !isTrueOf(line, lines, earlier, facts));

        expect(untrue, `seed ${seed}, read ${index + 1}`).toEqual([]);
      }
    }
  });

  test('reports each comment, review and reply once, however the reads fall', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);
      const first = reads[0] ?? readyFacts;
      const last = reads.at(-1) ?? readyFacts;
      const newCount = last.activityByOthers.length - first.activityByOthers.length;

      const stepLines = watch(reads).flat().filter(isActivityLine);
      const restart = takeSnapshot(first);
      const restartEvents = listEvents(restart, last, listChangesForRead(restart, last));
      const restartLines = restartEvents.filter(isActivityLine);

      expect(stepLines, `seed ${seed}`).toHaveLength(newCount);
      expect(restartLines, `seed ${seed}`).toEqual(stepLines);
    }
  });

  test('reports each review of the head once, at the first read that finds its bot asked no longer', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);
      const first = reads[0] ?? readyFacts;
      const reportedIds = new Set(first.botReviews.flatMap((review) => review.reviewIdsOnHead));

      for (const [index, events] of watch(reads).entries()) {
        const earlier = reads[index] ?? readyFacts;
        const facts = reads[index + 1] ?? readyFacts;

        if (earlier.head !== facts.head) {
          reportedIds.clear();
        }

        const finishedReviews = facts.botReviews.filter((review) => review.state === 'this-head');

        const expected = finishedReviews
          .flatMap((review) => {
            const newIds = review.reviewIdsOnHead.filter((id) => !reportedIds.has(id));

            return newIds.map(() => `Bot review: this-head ${review.login}`);
          })
          .toSorted();

        for (const id of finishedReviews.flatMap((review) => review.reviewIdsOnHead)) {
          reportedIds.add(id);
        }

        const botLines = events.filter((line) => line.startsWith('Bot review: '));

        expect(botLines, `seed ${seed}, read ${index + 1}`).toEqual(expected);
      }
    }
  });

  test('reports every finished check of the head it reads, in any order of heads and results', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);
      const reported = new Set(listFinishedCheckLines(reads[0] ?? readyFacts));

      for (const [index, events] of watch(reads).entries()) {
        const earlier = reads[index] ?? readyFacts;
        const facts = reads[index + 1] ?? readyFacts;

        if (earlier.head !== facts.head) {
          reported.clear();
        }

        for (const line of events) {
          reported.add(line);
        }

        const unreported = listFinishedCheckLines(facts).filter((line) => !reported.has(line));

        expect(unreported, `seed ${seed}, read ${index + 1}`).toEqual([]);
      }
    }
  });

  test('reports one line for each finished result of a name and an app that the read before did not show', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, events] of watch(reads).entries()) {
        const earlier = reads[index] ?? readyFacts;
        const facts = reads[index + 1] ?? readyFacts;
        const earlierRows = earlier.head === facts.head ? listCountedChecks(earlier) : [];
        const expected = listResultLines(listCountedChecks(facts), earlierRows.map(nameResult));

        const checkLines = events.filter((line) => line.startsWith('Check: '));

        expect(checkLines, `seed ${seed}, read ${index + 1}`).toEqual(expected);
      }
    }
  });

  test('reports a move of the base branch exactly when it touches a file of an open pull request, or may touch one', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, events] of watch(reads).entries()) {
        const earlier = reads[index] ?? readyFacts;
        const facts = reads[index + 1] ?? readyFacts;
        const expected = describeBaseMove(earlier, facts);

        const baseLines = events.filter((line) => line.startsWith('Base: '));

        expect(baseLines, `seed ${seed}, read ${index + 1}`).toEqual(expected);
      }
    }
  });
});

describe('reportRead across reads', () => {
  test('reports each read of a first watcher as a model of its facts does', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, watcher] of followFirstWatcher(reads).entries()) {
        const facts = reads[index] ?? readyFacts;

        const report = reportRead(
          watcher.snapshot,
          facts,
          listChangesForRead(watcher.snapshot, facts),
        );

        expect(report, `seed ${seed}, read ${index}`).toEqual(modelRead(watcher.model, facts));
      }
    }
  });

  test('reports the read after a restart as the model does, whatever reads the watcher missed', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);
      const last = reads.at(-1) ?? readyFacts;
      const restarts = followFirstWatcher(reads).slice(1, -1);

      for (const [index, watcher] of restarts.entries()) {
        const report = reportRead(
          watcher.snapshot,
          last,
          listChangesForRead(watcher.snapshot, last),
        );

        expect(report, `seed ${seed}, restart ${index}`).toEqual(modelRead(watcher.model, last));
      }
    }
  });

  test('marks a failed required check, new activity, a conflict or a wanted update as needing action', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, watcher] of followFirstWatcher(reads).entries()) {
        const facts = reads[index] ?? readyFacts;

        const report = reportRead(
          watcher.snapshot,
          facts,
          listChangesForRead(watcher.snapshot, facts),
        );

        const hasActionLine = report.lines.some(
          (line) => isProblemLine(line, facts) || isActivityLine(line),
        );

        const expected = facts.state === 'open' && hasActionLine;

        expect(report.needsAction, `seed ${seed}, read ${index}`).toBe(expected);
      }
    }
  });

  test('lists each blocking failed check and merge state whose event needs action', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, events] of watch(reads).entries()) {
        const facts: PullRequestFacts = { ...(reads[index + 1] ?? readyFacts), state: 'open' };
        const startSnapshot = takeStartSnapshot(facts);
        const start = reportRead(startSnapshot, facts, listChangesForRead(startSnapshot, facts));

        const unlisted = events
          .filter((line) => isProblemLine(line, facts))
          .filter((line) => !start.lines.includes(line));

        expect(unlisted, `seed ${seed}, read ${index + 1}`).toEqual([]);
      }
    }
  });

  test('lists the same problems however the reads before fell', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);
      const last = reads.at(-1) ?? readyFacts;

      const failedRows = last.checks.filter((row) => row.isRequired && row.state === 'failed');
      const expected = last.state === 'open' ? listResultLines(failedRows) : [];
      const snapshots = [takeStartSnapshot(last)];

      // A closed or merged pull request can still report newly failed checks as events.
      if (last.state === 'open') {
        for (const watcher of followFirstWatcher(reads).slice(1)) {
          snapshots.push(watcher.snapshot);
        }
      }

      for (const [index, previous] of snapshots.entries()) {
        const report = reportRead(previous, last, listChangesForRead(previous, last));

        const failedCheckLines = report.lines
          .filter((line) => isProblemLine(line, last) && line.startsWith('Check: failed '))
          .toSorted();

        expect(failedCheckLines, `seed ${seed}, snapshot ${index}`).toEqual(expected);
      }
    }
  });
});
