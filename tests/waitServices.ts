import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { Clock, Duration, Effect } from 'effect';

import { Git } from '../src/core/git.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

// The time of a test, in milliseconds that only the test moves. The wall clock stands at `wall`, or
// at the Unix epoch without it.
export interface TestTime {
  now: () => number;
  sleep: (milliseconds: number) => void;
  wall?: number;
}

const nanosecondsPerMillisecond = 1_000_000n;

export const refuseTime: TestTime = {
  now: () => {
    throw new Error('this command must not read the clock');
  },
  sleep: () => {
    throw new Error('this command must not sleep');
  },
};

// fyr measures time on the monotonic clock. Effect reads the wall time too, as for the length of a
// span, so that time stands still.
const makeClock = (time: TestTime): Clock.Clock => {
  const readNanoseconds = (): bigint => BigInt(time.now()) * nanosecondsPerMillisecond;
  const wall = time.wall ?? 0;
  const wallNanoseconds = BigInt(wall) * nanosecondsPerMillisecond;

  return {
    currentTimeMillisUnsafe: () => wall,
    currentTimeMillis: Effect.succeed(wall),
    currentTimeNanosUnsafe: () => wallNanoseconds,
    currentTimeNanos: Effect.succeed(wallNanoseconds),
    monotonicTimeNanosUnsafe: readNanoseconds,
    monotonicTimeNanos: Effect.sync(readNanoseconds),
    sleep: (duration) =>
      Effect.sync(() => {
        time.sleep(Duration.toMillis(duration));
      }),
  };
};

// Runs `effect` on a clock that reads `time.now` and whose sleeps call `time.sleep` and return.
export const withTime =
  (time: TestTime) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value, Failure, Services> =>
    effect.pipe(Effect.provideService(Clock.Clock, makeClock(time)));

// A folder for the state of a watcher, as `findStateFolder` names it inside a git folder.
export const makeStateFolder = (): string => {
  const folder = join(makeTemporaryFolder('fyr-wait-'), 'fyr', 'pr-wait');

  mkdirSync(folder, { recursive: true });

  return folder;
};

const isGitFolderLookup = (gitArguments: readonly string[]): boolean =>
  gitArguments.includes('--git-common-dir');

// Runs `effect` with a git that names the git folder of `stateFolder` and runs nothing else.
export const withStateFolder =
  (stateFolder: string) =>
  <Value, Failure, Services>(
    effect: Effect.Effect<Value, Failure, Services>,
  ): Effect.Effect<Value, Failure, Exclude<Services, Git>> => {
    const gitFolder = dirname(dirname(stateFolder));

    return effect.pipe(
      Effect.provideService(Git, {
        run: (gitArguments) => {
          if (isGitFolderLookup(gitArguments)) {
            return Effect.succeed(`${gitFolder}\n`);
          }

          const command = gitArguments.join(' ');

          return Effect.die(new Error(`the test has no answer for git ${command}`));
        },
      }),
    );
  };
