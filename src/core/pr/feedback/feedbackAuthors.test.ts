import { describe, expect, test } from 'vitest';

import { makeFeedbackGh } from '../../../../tests/feedbackGh.ts';
import { repository } from '../../../../tests/pullRequestResponse.ts';
import { makeAuthorKinds } from './feedbackAuthors.ts';

describe('makeAuthorKinds', () => {
  test('reads the kind of an account from its permission, once per login', () => {
    const calls: string[][] = [];
    const runGh = makeFeedbackGh({ permissions: { octocat: 'admin', hubot: 'write' } }, calls);
    const findKind = makeAuthorKinds(repository, runGh);
    const octocat = { login: 'octocat', isBot: false };

    const kinds = [
      findKind(octocat),
      findKind({ login: 'hubot', isBot: false }),
      findKind(octocat),
      findKind({ login: 'stranger', isBot: false }),
    ];

    expect({ kinds, paths: calls.map((ghArguments) => ghArguments[1]) }).toEqual({
      kinds: ['admin', 'write', 'admin', 'other'],
      paths: [
        'repos/sQVe/fyr/collaborators/octocat/permission',
        'repos/sQVe/fyr/collaborators/hubot/permission',
        'repos/sQVe/fyr/collaborators/stranger/permission',
      ],
    });
  });

  test('calls a Bot a bot and a deleted account other, without asking GitHub', () => {
    const calls: string[][] = [];
    const runGh = makeFeedbackGh({ permissions: { copilot: 'admin' } }, calls);
    const findKind = makeAuthorKinds(repository, runGh);

    const kinds = [findKind({ login: 'copilot', isBot: true }), findKind(undefined)];

    expect({ kinds, calls }).toEqual({ kinds: ['bot', 'other'], calls: [] });
  });
});
