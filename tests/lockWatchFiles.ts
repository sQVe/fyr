import { rmSync, writeFileSync } from 'node:fs';

import { Effect } from 'effect';
import type { PlatformError } from 'effect';

import type { ChangeFiles } from './lockFiles.ts';

export type Moment =
  | 'beforeFirstChange'
  | 'beforeLink'
  | 'beforeOwnFileRemoval'
  | 'beforeStaleRemoval';

export type Action = Effect.Effect<void, PlatformError.PlatformError>;

const act = (actions: Map<Moment, Action>, moment: Moment): Action =>
  Effect.suspend(() => {
    const action = actions.get(moment);

    actions.delete(moment);

    return action ?? Effect.void;
  });

const actBeforeRemoval = (actions: Map<Moment, Action>, path: string): Action =>
  path.endsWith('.lock')
    ? act(actions, 'beforeFirstChange').pipe(Effect.andThen(act(actions, 'beforeStaleRemoval')))
    : act(actions, 'beforeOwnFileRemoval');

// Files on which another watcher acts while the lock is taken: once for each moment, right before
// the taker first changes a file, links its own lock, removes its own file, or removes a stale
// lock.
export const watchFiles =
  (actions: Map<Moment, Action>): ChangeFiles =>
  (files) => ({
    ...files,
    remove: (path, options) =>
      actBeforeRemoval(actions, path).pipe(Effect.andThen(files.remove(path, options))),
    writeFileString: (path, data, options) =>
      act(actions, 'beforeFirstChange').pipe(
        Effect.andThen(files.writeFileString(path, data, options)),
      ),
    link: (existingPath, newPath) =>
      act(actions, 'beforeLink').pipe(Effect.andThen(files.link(existingPath, newPath))),
  });

export const watchOnce = (moment: Moment, action: Action): ChangeFiles =>
  watchFiles(new Map([[moment, action]]));

export const writeLock = (lockPath: string, content: string): Action =>
  Effect.sync(() => {
    writeFileSync(lockPath, content);
  });

export const removeLock = (lockPath: string): Action =>
  Effect.sync(() => {
    rmSync(lockPath);
  });
