import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { listEvents, listProblems, takeSnapshot } from '../events.ts';
import type { PullRequestEvent, Snapshot } from '../events.ts';
import { listBaseChanges, listenForEvents, readWatchedPullRequest } from '../gh.ts';
import type { PullRequestFacts, RunGh } from '../gh.ts';
import { describeStatus, isGreen } from '../status.ts';
import { loadSnapshot, saveSnapshot, takeLock } from './waitStore.ts';

export type WaitCondition = 'ready' | 'green' | 'any-change';

export type WaitOutcome = 'met' | 'merged' | 'closed' | 'needs-action';

export interface WaitEffects {
  runGh: RunGh;
  sleep: (milliseconds: number) => void;
  findStateFolder: () => string;
}

export interface WaitOutput {
  line: (line: string) => void;
  notice: (text: string) => void;
}

interface Watch {
  number: number;
  condition: WaitCondition;
  folder: string;
  // The node ID of the pull request, which names its lock and its saved state.
  id: string;
}

// An event wakes the watcher at once. The timeout only bounds how late it sees what gh reports no
// event for: a comment in the conversation, or a change made while gh was not listening.
const listenTimeoutSeconds = 60;

// Without events, a read on this interval is the only way to see a check finish.
const pollIntervalSeconds = 30;

const millisecondsPerSecond = 1000;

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

// The lines of one read: its events, then each problem that none of its events names.
const listLines = (facts: PullRequestFacts, events: PullRequestEvent[]): string[] => {
  const eventLines = events.map((event) => event.line);
  const otherProblems = listProblems(facts).filter((line) => !eventLines.includes(line));

  return [...eventLines, ...otherProblems];
};

// Waits for the next reason to read the pull request again. Returns whether gh can still listen.
const pause = (
  url: string,
  canListen: boolean,
  effects: WaitEffects,
  output: WaitOutput,
): boolean => {
  if (canListen) {
    const result = listenForEvents(url, listenTimeoutSeconds, effects.runGh);

    if (result.outcome !== 'failed') {
      return true;
    }

    output.notice(
      'gh event listen failed, so pr wait reads the pull request every ' +
        `${pollIntervalSeconds} seconds: ${result.message}`,
    );
  }

  effects.sleep(pollIntervalSeconds * millisecondsPerSecond);

  return false;
};

// A first watcher has no earlier read to compare with, so it starts from what it reads now. It
// still reports a pull request that is no longer open.
const findStartSnapshot = (watch: Watch, facts: PullRequestFacts): Snapshot => {
  const saved = loadSnapshot(watch.folder, watch.id);

  return saved ?? { ...takeSnapshot(facts), state: 'open' };
};

const watchPullRequest = (watch: Watch, effects: WaitEffects, output: WaitOutput): WaitOutcome => {
  let facts = readWatchedPullRequest(watch.number, effects.runGh);
  let snapshot = findStartSnapshot(watch, facts);
  let canListen = true;

  const compareBaseHeads = (earlierHead: string, head: string): string[] =>
    listBaseChanges(earlierHead, head, effects.runGh);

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

    canListen = pause(facts.url, canListen, effects, output);
    facts = readWatchedPullRequest(watch.number, effects.runGh);
  }
};

// Reports each event of the pull request until `condition` holds, the pull request ends, or it
// needs action. One watcher at a time may wait for a pull request.
export const waitForPullRequest = (
  number: number,
  condition: WaitCondition,
  effects: WaitEffects,
  output: WaitOutput,
): WaitOutcome => {
  // The ID names the lock, so this read comes before the lock. Another watcher may report and save
  // until the lock is taken, so the watcher compares and saves only reads from after it.
  const { id, url } = readWatchedPullRequest(number, effects.runGh);
  const folder = effects.findStateFolder();
  const lock = takeLock(folder, id);

  if (lock.outcome === 'held') {
    throw new Error(`process ${lock.pid} already waits for ${url}`);
  }

  try {
    return watchPullRequest({ number, condition, folder, id }, effects, output);
  } finally {
    lock.release();
  }
};
