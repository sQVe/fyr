import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { makePublishWorld, withWorld, writePublishPlan } from '../../../../tests/publishWorld.ts';
import { previewPublish } from './publish.ts';

describe('the remote branch of a preflight', () => {
  it.effect('reads the rules that rewrite a URL once', () =>
    Effect.gen(function* () {
      const world = makePublishWorld();
      const { planPath } = yield* writePublishPlan(world);
      const { runGit } = world;
      const ruleReads: string[][] = [];

      world.runGit = (gitArguments, environment) => {
        if (gitArguments.includes('--get-regexp')) {
          ruleReads.push(gitArguments);
        }

        return runGit(gitArguments, environment);
      };

      const preview = yield* previewPublish(planPath, undefined).pipe(withWorld(world));

      expect(preview.outcome).toBe('clear');
      expect(ruleReads).toHaveLength(1);
    }),
  );
});
