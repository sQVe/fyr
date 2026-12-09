import { chmodSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { captureError, makeHome, makeSource, pathsFor } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

const isRoot = process.getuid?.() === 0;

describe('planInstall with links and folders that mislead', () => {
  test.skipIf(isRoot)(
    'throws an error it cannot read past instead of calling it a link loop',
    () => {
      const source = makeSource();
      const home = makeHome(['.claude']);
      chmodSync(join(home, '.claude'), 0o000);

      expect(captureError(() => planInstall(pathsFor(home, source)))).toMatchObject({
        code: 'EACCES',
      });
    },
  );
});
