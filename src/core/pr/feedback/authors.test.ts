import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import { withGh } from '../../../../tests/ghService.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { makeAuthorKinds } from './authors.ts';

describe('makeAuthorKinds', () => {
  it.effect('reads the kind of an account from its permission, once per login', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const runGh = makeFeedbackGh({ permissions: { octocat: 'admin', hubot: 'write' } }, calls);
      const findKind = makeAuthorKinds(repository);
      const octocat = { login: 'octocat', isBot: false };

      const kinds = yield* Effect.all([
        findKind(octocat),
        findKind({ login: 'hubot', isBot: false }),
        findKind(octocat),
        findKind({ login: 'stranger', isBot: false }),
      ]).pipe(withGh(runGh));

      expect({ kinds, paths: calls.map((ghArguments) => ghArguments[1]) }).toEqual({
        kinds: ['admin', 'write', 'admin', 'other'],
        paths: [
          'repos/sQVe/fyr/collaborators/octocat/permission',
          'repos/sQVe/fyr/collaborators/hubot/permission',
          'repos/sQVe/fyr/collaborators/stranger/permission',
        ],
      });
    }),
  );

  it.effect('calls a Bot a bot and a deleted account other, without asking GitHub', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const runGh = makeFeedbackGh({ permissions: { copilot: 'admin' } }, calls);
      const findKind = makeAuthorKinds(repository);

      const kinds = yield* Effect.all([
        findKind({ login: 'copilot', isBot: true }),
        findKind(undefined),
      ]).pipe(withGh(runGh));

      expect({ kinds, calls }).toEqual({ kinds: ['bot', 'other'], calls: [] });
    }),
  );
});
