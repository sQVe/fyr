import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { listEvents, takeSnapshot } from '../events.ts';
import type { PullRequestEvent, Snapshot } from '../events.ts';
import { listenForEvents, readPullRequest } from '../gh.ts';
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
  event: (line: string) => void;
  notice: (text: string) => void;
}

interface Watch {
  number: number;
  condition: WaitCondition;
  folder: string;
}

// An event wakes the watcher at once. The timeout only bounds how late it sees what gh reports no
// event for: a comment, a reply in a thread, or a change made while gh was not listening.
const listenTimeoutSeconds = 60;

// Without events, a read on this interval is the only way to see a check finish.
const pollIntervalSeconds = 30;

const millisecondsPerSecond = 1000;

export const sleepProcess = (milliseconds: number): void => {
  const neverNotified = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

  Atomics.wait(neverNotified, 0, 0, milliseconds);
};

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

  return join(result.stdout.trim(), 'fyr', 'pr-wait');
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

  if (events.some((event) => event.needsAction)) {
    return 'needs-action';
  }

  return holds(condition, facts, events) ? 'met' : undefined;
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
const findStartSnapshot = (folder: string, facts: PullRequestFacts): Snapshot => {
  const saved = loadSnapshot(folder, facts.url);

  return saved ?? { ...takeSnapshot(facts), state: 'open' };
};

const watchPullRequest = (
  watch: Watch,
  firstFacts: PullRequestFacts,
  effects: WaitEffects,
  output: WaitOutput,
): WaitOutcome => {
  let snapshot = findStartSnapshot(watch.folder, firstFacts);
  let facts = firstFacts;
  let canListen = true;

  for (;;) {
    const events = listEvents(snapshot, facts);

    for (const event of events) {
      output.event(event.line);
    }

    snapshot = takeSnapshot(facts);
    saveSnapshot(watch.folder, facts.url, snapshot);

    const outcome = findOutcome(watch.condition, facts, events);

    if (outcome !== undefined) {
      return outcome;
    }

    canListen = pause(facts.url, canListen, effects, output);
    facts = readPullRequest(watch.number, effects.runGh);
  }
};

// Reports each event of the pull request until `condition` holds, the pull request ends, or an
// event needs action. One watcher at a time may wait for a pull request.
export const waitForPullRequest = (
  number: number,
  condition: WaitCondition,
  effects: WaitEffects,
  output: WaitOutput,
): WaitOutcome => {
  const firstFacts = readPullRequest(number, effects.runGh);
  const folder = effects.findStateFolder();
  const lock = takeLock(folder, firstFacts.url);

  if (lock.outcome === 'held') {
    throw new Error(`process ${lock.pid} already waits for ${firstFacts.url}`);
  }

  try {
    return watchPullRequest({ number, condition, folder }, firstFacts, effects, output);
  } finally {
    lock.release();
  }
};
