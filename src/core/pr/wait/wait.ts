import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { listEvents, listProblems, takeSnapshot } from '../events.ts';
import type { PullRequestEvent, Snapshot } from '../events.ts';
import {
  findBranchPullRequestOf,
  findRepository,
  listBaseChanges,
  listenForEvents,
  readWatchedPullRequest,
} from '../gh.ts';
import type { BaseChanges, PullRequestFacts, Repository, RunGh } from '../gh.ts';
import { describeStatus, isGreen } from '../status.ts';
import { loadSnapshot, saveSnapshot, takeLock } from './waitStore.ts';

export type WaitCondition = 'ready' | 'green' | 'any-change';

export type WaitOutcome = 'met' | 'merged' | 'closed' | 'needs-action' | 'timed-out';

export interface WaitRequest {
  // Without a number the watcher waits for the pull request of the branch that is checked out.
  number: number | undefined;
  condition: WaitCondition;
  // The watcher gives up after this many minutes. Without them it waits for as long as it takes.
  timeoutMinutes: number | undefined;
}

export interface WaitEffects {
  runGh: RunGh;
  sleep: (milliseconds: number) => void;
  // The milliseconds on a clock that never goes back.
  now: () => number;
  findStateFolder: () => string;
}

export interface WaitOutput {
  line: (line: string) => void;
  notice: (text: string) => void;
}

interface Watch {
  // The repository that gh used when the watcher started. Every call of the run names it.
  repository: Repository;
  number: number;
  condition: WaitCondition;
  folder: string;
  // The node ID of the pull request, which names its lock and its saved state.
  id: string;
  // The address of the pull request when the watcher started.
  url: string;
  // The time on the clock at which the watcher gives up, when it has a limit.
  deadline: number | undefined;
}

// An event wakes the watcher at once. The timeout only bounds how late it sees what gh reports no
// event for: a comment in the conversation, or a change made while gh was not listening.
const listenTimeoutSeconds = 60;

// Without events, a read on this interval is the only way to see a check finish.
const pollIntervalSeconds = 30;

const millisecondsPerSecond = 1000;

const millisecondsPerMinute = 60_000;

// Every worktree of a repository shares this folder, so they share the lock of a pull request too.
export const findStateFolder = (workingFolder: string, environment: NodeJS.ProcessEnv): string => {
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: workingFolder,
    encoding: 'utf8',
    env: environment,
  });

  if (result.error !== undefined) {
    throw new Error(`git could not start: ${result.error.message}`);
  }

  if (result.status !== 0) {
    throw new Error(`git could not find the repository: ${result.stderr.trim()}`);
  }

  // git ends its answer with one line feed. Any other space at an end belongs to the name.
  const gitFolder = result.stdout.replace(/\n$/u, '');

  return join(gitFolder, 'fyr', 'pr-wait');
};

const holds = (
  condition: WaitCondition,
  facts: PullRequestFacts,
  events: PullRequestEvent[],
): boolean => {
  if (condition === 'ready') {
    return describeStatus(facts).isReady;
  }

  return condition === 'green' ? isGreen(facts) : events.length > 0;
};

// A problem needs action for as long as it lasts, so it counts on every read. A comment, review or
// reply needs action once, as the event of the read that finds it.
const findOutcome = (
  condition: WaitCondition,
  facts: PullRequestFacts,
  events: PullRequestEvent[],
): WaitOutcome | undefined => {
  if (facts.state === 'merged') {
    return 'merged';
  }

  if (facts.state === 'closed') {
    return 'closed';
  }

  const hasProblem = listProblems(facts).length > 0;

  if (hasProblem || events.some((event) => event.needsAction)) {
    return 'needs-action';
  }

  return holds(condition, facts, events) ? 'met' : undefined;
};

// The lines of one read: its events, then each problem that none of its events names. Two checks
// can share the text of a line, so an event names one problem of its text and no more.
const listLines = (facts: PullRequestFacts, events: PullRequestEvent[]): string[] => {
  const eventLines = events.map((event) => event.line);
  const unmatchedLines = [...eventLines];
  const otherProblems: string[] = [];

  for (const problem of listProblems(facts)) {
    const index = unmatchedLines.indexOf(problem);

    if (index === -1) {
      otherProblems.push(problem);
    } else {
      unmatchedLines.splice(index, 1);
    }
  }

  return [...eventLines, ...otherProblems];
};

// Listens for an event for at most `seconds`. Returns whether gh can still listen.
const listen = (
  url: string,
  seconds: number,
  effects: WaitEffects,
  output: WaitOutput,
): boolean => {
  const result = listenForEvents(url, seconds, effects.runGh);

  if (result.outcome !== 'failed') {
    return true;
  }

  output.notice(
    'gh event listen failed, so pr wait reads the pull request every ' +
      `${pollIntervalSeconds} seconds: ${result.message}`,
  );

  return false;
};

// The time starts when the command starts, before it asks gh for anything.
const findDeadline = (
  timeoutMinutes: number | undefined,
  effects: WaitEffects,
): number | undefined =>
  timeoutMinutes === undefined ? undefined : effects.now() + timeoutMinutes * millisecondsPerMinute;

// A watcher without a deadline has all the time there is.
const findTimeLeft = (deadline: number | undefined, effects: WaitEffects): number =>
  deadline === undefined ? Number.POSITIVE_INFINITY : deadline - effects.now();

// The next read is due when the time is up at the latest, so the watcher listens no longer than
// that. gh takes its timeout in whole seconds.
const limitListen = (timeLeft: number): number => {
  const secondsLeft = Math.ceil(timeLeft / millisecondsPerSecond);

  return Math.min(listenTimeoutSeconds, secondsLeft);
};

// Sleeps until the next read is due. It asks for the time left now, because gh may have failed to
// listen late.
const sleepUntilRead = (deadline: number | undefined, effects: WaitEffects): void => {
  const timeLeft = findTimeLeft(deadline, effects);
  const sleepMilliseconds = Math.min(pollIntervalSeconds * millisecondsPerSecond, timeLeft);

  if (sleepMilliseconds > 0) {
    effects.sleep(sleepMilliseconds);
  }
};

// A first watcher has no earlier read to compare with, so it starts from what it reads now. It
// still reports a pull request that is no longer open.
const findStartSnapshot = (watch: Watch, facts: PullRequestFacts): Snapshot => {
  const saved = loadSnapshot(watch.folder, watch.id);

  return saved ?? { ...takeSnapshot(facts), state: 'open' };
};

// A name can go to another repository during a run, as when the watched one is renamed and a new
// one takes its name. A read then returns the pull request that has the same number there. The
// node ID tells the two apart.
const readWatched = (watch: Watch, effects: WaitEffects): PullRequestFacts => {
  const facts = readWatchedPullRequest(watch.repository, watch.number, effects.runGh);

  if (facts.id !== watch.id) {
    throw new Error(
      `gh now reads ${facts.url} in place of ${watch.url}, so the name of the repository ` +
        'went to another one',
    );
  }

  return facts;
};

const watchPullRequest = (watch: Watch, effects: WaitEffects, output: WaitOutput): WaitOutcome => {
  let facts = readWatched(watch, effects);
  let snapshot = findStartSnapshot(watch, facts);
  let canListen = true;

  const compareBaseHeads = (earlierHead: string, head: string): BaseChanges =>
    listBaseChanges(watch.repository, earlierHead, head, effects.runGh);

  for (;;) {
    const events = listEvents(snapshot, facts, compareBaseHeads);

    for (const line of listLines(facts, events)) {
      output.line(line);
    }

    snapshot = takeSnapshot(facts);
    saveSnapshot(watch.folder, watch.id, snapshot);

    const outcome = findOutcome(watch.condition, facts, events);

    if (outcome !== undefined) {
      return outcome;
    }

    const timeLeft = findTimeLeft(watch.deadline, effects);

    if (timeLeft <= 0) {
      output.line('Timed out');

      return 'timed-out';
    }

    const listenSeconds = limitListen(timeLeft);

    canListen = canListen && listen(facts.url, listenSeconds, effects, output);

    if (!canListen) {
      sleepUntilRead(watch.deadline, effects);
    }

    facts = readWatched(watch, effects);
  }
};

// Reports each event of the pull request until its condition holds, the pull request ends, it needs
// action, or the time of the request has passed. One watcher at a time may wait for a pull request.
export const waitForPullRequest = (
  request: WaitRequest,
  effects: WaitEffects,
  output: WaitOutput,
): WaitOutcome => {
  const { condition, timeoutMinutes } = request;
  const deadline = findDeadline(timeoutMinutes, effects);
  const repository = findRepository(effects.runGh);
  const number = request.number ?? findBranchPullRequestOf(repository, effects.runGh);

  // The ID names the lock, so this read comes before the lock. Another watcher may report and save
  // until the lock is taken, so the watcher compares and saves only reads from after it.
  const { id, url } = readWatchedPullRequest(repository, number, effects.runGh);
  const folder = effects.findStateFolder();
  const lock = takeLock(folder, id);

  if (lock.outcome === 'held') {
    throw new Error(`process ${lock.pid} already waits for ${url}`);
  }

  try {
    const watch = { repository, number, condition, folder, id, url, deadline };

    return watchPullRequest(watch, effects, output);
  } finally {
    lock.release();
  }
};
