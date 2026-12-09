import { linkSync, rmSync, writeFileSync } from 'node:fs';

import type { LockFiles } from '../src/core/lock.ts';
import { storeFiles } from './storeFiles.ts';

type Moment = 'beforeFirstChange' | 'beforeLink' | 'beforeStaleRemoval';

// Let another watcher act before this one changes, links, or removes a lock file.
export const watchFiles = (): { files: LockFiles; actions: Map<Moment, () => void> } => {
  const actions = new Map<Moment, () => void>();

  const act = (moment: Moment): void => {
    const action = actions.get(moment);

    actions.delete(moment);
    action?.();
  };

  const removeAfterWatcher: LockFiles['rmSync'] = (path, options) => {
    if (String(path).endsWith('.lock')) {
      act('beforeFirstChange');
      act('beforeStaleRemoval');
    }

    rmSync(path, options);
  };

  const writeAfterWatcher: LockFiles['writeFileSync'] = (path, data, options) => {
    act('beforeFirstChange');
    writeFileSync(path, data, options);
  };

  const linkAfterWatcher: LockFiles['linkSync'] = (existingPath, newPath) => {
    act('beforeLink');
    linkSync(existingPath, newPath);
  };

  const files = {
    ...storeFiles,
    rmSync: removeAfterWatcher,
    linkSync: linkAfterWatcher,
    writeFileSync: writeAfterWatcher,
  };

  return { files, actions };
};
