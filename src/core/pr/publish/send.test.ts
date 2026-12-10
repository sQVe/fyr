import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  asRead,
  existingPullRequest,
  makePublishWorld,
  withWorld,
  writePublishPlan,
} from '../../../../tests/publishWorld.ts';
import { publishPullRequest } from './publish.ts';

const textFields = /^(?:title|body)=/u;

describe('the edit of a pull request', () => {
  it.effect.each<[string, string, Record<string, string>, string]>([
    ['title', 'body', { body: 'New body.\n' }, 'body=New body.\n'],
    ['body', 'title', { title: 'feat: read all' }, 'title=feat: read all'],
  ])('sends no %s with an edit of the %s alone', ([_left, _changed, changes, sentField]) =>
    Effect.gen(function* () {
      const pullRequest = existingPullRequest();
      const world = makePublishWorld([pullRequest]);

      world.pushToRemote(world.head);

      const { planPath, digest } = yield* writePublishPlan(world, {
        lease: world.head,
        pullRequest: asRead(pullRequest),
        title: pullRequest.title,
        body: pullRequest.body,
        draft: pullRequest.isDraft,
        ...changes,
      });

      const result = yield* publishPullRequest(planPath, digest, undefined).pipe(withWorld(world));

      const sent = world.gitHub.writes.flatMap((ghArguments) =>
        ghArguments.filter((argument) => textFields.test(argument)),
      );

      expect(result.outcome).toBe('published');
      expect(sent).toEqual([sentField]);
    }),
  );
});
