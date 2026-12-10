import { chmodSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { makeHome, makeSource, pathsFor } from './fixtures/scenario.ts';
import { planInstall } from './install.ts';

const isRoot = process.getuid?.() === 0;

describe('planInstall with links and folders that mislead', () => {
  it.effect.skipIf(isRoot)(
    'throws an error it cannot read past instead of calling it a link loop',
    () =>
      Effect.gen(function* () {
        const source = makeSource();
        const home = makeHome(['.claude']);
        chmodSync(join(home, '.claude'), 0o000);

        const failure = yield* Effect.flip(planInstall(pathsFor(home, source)));

        expect(failure.cause).toMatchObject({ code: 'EACCES' });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
