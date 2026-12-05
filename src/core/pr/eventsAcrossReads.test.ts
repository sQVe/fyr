import { describe, expect, test } from 'vitest';

import { readyFacts } from '../../../tests/pullRequestFacts.ts';
import { listEvents, listProblems, takeNextSnapshot, takeSnapshot } from './events.ts';
import type { PullRequestEvent } from './events.ts';
import type { Activity, BaseChanges, BotReview, CheckState, PullRequestFacts } from './gh.ts';
import { listCountedChecks } from './status.ts';
import type { CheckRow } from './status.ts';

type Random = () => number;

type Check = PullRequestFacts['checks'][number];

interface SubmittedBotReview {
  id: string;
  login: string;
  head: string;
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
const watch = (reads: PullRequestFacts[]): PullRequestEvent[][] => {
  let snapshot = takeSnapshot(reads[0] ?? readyFacts);

  return reads.slice(1).map((facts) => {
    const events = listEvents(snapshot, facts, listBaseChanges);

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

describe('listEvents across reads', () => {
  test('reports nothing when a read finds what the read before it found', () => {
    for (const seed of seeds) {
      for (const facts of makeReads(seed)) {
        const events = listEvents(takeSnapshot(facts), facts, listBaseChanges);

        expect(events, `seed ${seed}`).toEqual([]);
      }
    }
  });

  test('reports only what is true of the read', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, events] of watch(reads).entries()) {
        const earlier = reads[index] ?? readyFacts;
        const facts = reads[index + 1] ?? readyFacts;
        const lines = events.map((event) => event.line);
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

      const stepLines = watch(reads)
        .flat()
        .map((event) => event.line)
        .filter(isActivityLine);

      const restartLines = listEvents(takeSnapshot(first), last, listBaseChanges)
        .map((event) => event.line)
        .filter(isActivityLine);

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

        const botLines = events
          .map((event) => event.line)
          .filter((line) => line.startsWith('Bot review: '));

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

        for (const event of events) {
          reported.add(event.line);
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

        const checkLines = events
          .map((event) => event.line)
          .filter((line) => line.startsWith('Check: '));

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

        const baseLines = events
          .map((event) => event.line)
          .filter((line) => line.startsWith('Base: '));

        expect(baseLines, `seed ${seed}, read ${index + 1}`).toEqual(expected);
      }
    }
  });

  test('marks a failed check, a new comment, review or reply, a conflict and a wanted update as needing action, and nothing else', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, events] of watch(reads).entries()) {
        const facts = reads[index + 1] ?? readyFacts;

        const expected = events.map((event) => {
          const isBehind = event.line === 'Merge state: BEHIND';
          const needsUpdate = isBehind && facts.requiresUpToDateBranch;
          const isProblem = /^(?:Check: failed |Merge state: DIRTY$)/u.test(event.line);

          return isProblem || needsUpdate || isActivityLine(event.line);
        });

        expect(
          events.map((event) => event.needsAction),
          `seed ${seed}, read ${index + 1}`,
        ).toEqual(expected);
      }
    }
  });

  test('lists as a problem each failed check and merge state whose event needs action', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);

      for (const [index, events] of watch(reads).entries()) {
        const facts = reads[index + 1] ?? readyFacts;
        const problems = listProblems({ ...facts, state: 'open' });

        const unlisted = events
          .filter((event) => event.needsAction && /^(?:Check|Merge state): /u.test(event.line))
          .filter((event) => !problems.includes(event.line));

        expect(unlisted, `seed ${seed}, read ${index + 1}`).toEqual([]);
      }
    }
  });

  test('lists the same problems however the reads before fell', () => {
    for (const seed of seeds) {
      const reads = makeReads(seed);
      const last = reads.at(-1) ?? readyFacts;

      const failedRows = listCountedChecks(last).filter((row) => row.state === 'failed');
      const expected = last.state === 'open' ? listResultLines(failedRows) : [];
      const checkProblems = listProblems(last).filter((line) => line.startsWith('Check: '));

      expect(checkProblems, `seed ${seed}`).toEqual(expected);
    }
  });
});
