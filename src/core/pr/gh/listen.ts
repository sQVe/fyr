import { Effect } from 'effect';

import { runGhCommand, runOnRunGh } from './process.ts';
import type { Gh, GhCommandError, RunGh } from './process.ts';

export type ListenResult =
  | { outcome: 'event' }
  | { outcome: 'timeout' }
  | { outcome: 'failed'; message: string };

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

const askForEvents = (url: string, timeoutSeconds: number): string[] => [
  'event',
  'listen',
  '--resource',
  url,
  '--event',
  eventTypes.join(','),
  '--timeout',
  `${timeoutSeconds}s`,
];

const answerListenFailure = (error: GhCommandError): ListenResult =>
  error.exitStatus === timeoutExitStatus
    ? { outcome: 'timeout' }
    : { outcome: 'failed', message: error.message };

// Returns when gh prints the first event. The event only says that something changed, so the
// caller reads the pull request again.
export const listenForEvents = (
  url: string,
  timeoutSeconds: number,
): Effect.Effect<ListenResult, never, Gh> =>
  runGhCommand(askForEvents(url, timeoutSeconds)).pipe(
    Effect.as<ListenResult>({ outcome: 'event' }),
    Effect.catchTag('GhCommandError', (error) => Effect.succeed(answerListenFailure(error))),
  );

export const listenForEventsSync = (
  url: string,
  timeoutSeconds: number,
  runGh: RunGh,
): ListenResult => runOnRunGh(listenForEvents(url, timeoutSeconds), runGh);
