import { describe, expect, test } from 'vitest';

import { parseFacts, read } from '../../../../tests/pullRequestFacts.ts';
import {
  comment,
  connection,
  earlierHead,
  head,
  makePullRequestResponse,
  review,
  reviewRequest,
  thread,
  threadComment,
} from '../../../../tests/pullRequestResponse.ts';
import { GhResponseError } from './response.ts';

describe('readPullRequest', () => {
  test('says per bot whether one of its reviews is on the head', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'copilot-pull-request-reviewer', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'CHANGES_REQUESTED', head),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('Bot', 'coderabbitai', 'COMMENTED', null),
        review('User', 'sQVe', 'COMMENTED', head),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'copilot-pull-request-reviewer', state: 'earlier-head', reviewIdsOnHead: [] },
      {
        login: 'github-actions',
        state: 'this-head',
        reviewIdsOnHead: [`review-github-actions-CHANGES_REQUESTED-${head}`],
      },
      { login: 'coderabbitai', state: 'earlier-head', reviewIdsOnHead: [] },
    ]);
  });

  test('reads a bot that is a requested reviewer as pending, whatever it reviewed before', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'copilot-pull-request-reviewer', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'COMMENTED', head),
        review('Bot', 'coderabbitai', 'COMMENTED', head),
      ]),
      reviewRequests: connection([
        reviewRequest('Bot', 'github-actions'),
        reviewRequest('Bot', 'new-bot'),
        reviewRequest('Bot', 'copilot-pull-request-reviewer'),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'copilot-pull-request-reviewer', state: 'pending', reviewIdsOnHead: [] },
      {
        login: 'github-actions',
        state: 'pending',
        reviewIdsOnHead: [`review-github-actions-COMMENTED-${head}`],
      },
      {
        login: 'coderabbitai',
        state: 'this-head',
        reviewIdsOnHead: [`review-coderabbitai-COMMENTED-${head}`],
      },
      { login: 'new-bot', state: 'pending', reviewIdsOnHead: [] },
    ]);
  });

  test('names each review of the head that a bot submitted, in the order of GitHub', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'github-actions', 'COMMENTED', head),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('Bot', 'github-actions', 'PENDING', head),
        review('Bot', 'github-actions', 'APPROVED', head),
      ]),
    });

    expect(facts.botReviews).toEqual([
      {
        login: 'github-actions',
        state: 'this-head',
        reviewIdsOnHead: [
          `review-github-actions-COMMENTED-${head}`,
          `review-github-actions-APPROVED-${head}`,
        ],
      },
    ]);
  });

  test('counts no review that GitHub makes to hold a reply of a bot as a review of that bot', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        { ...review('Bot', 'github-actions', 'COMMENTED', head), id: 'review-of-reply' },
        { ...review('Bot', 'coderabbitai', 'COMMENTED', head), id: 'review-of-other-reply' },
      ]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', 'github-actions', 'thread-1', 'review-of-reply'),
          threadComment('reply-2', 'coderabbitai', 'thread-1', 'review-of-other-reply'),
        ]),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'github-actions', state: 'earlier-head', reviewIdsOnHead: [] },
    ]);
  });

  test('counts a review of a bot that holds a reply and has a summary', () => {
    const summary = { id: 'review-1', body: 'See my reply.' };

    const facts = read({
      reviews: connection([{ ...review('Bot', 'github-actions', 'COMMENTED', head), ...summary }]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', 'github-actions', 'thread-1', 'review-1'),
        ]),
      ]),
    });

    expect(facts.botReviews).toEqual([
      { login: 'github-actions', state: 'this-head', reviewIdsOnHead: ['review-1'] },
    ]);
  });

  test('ignores a requested reviewer that is not a bot', () => {
    const facts = read({
      reviews: connection([]),
      reviewRequests: connection([
        reviewRequest('User', 'alice'),
        { requestedReviewer: { __typename: 'Team' } },
        { requestedReviewer: null },
      ]),
    });

    expect(facts.botReviews).toEqual([]);
  });

  test('ignores a bot review that is not submitted and a review without an author', () => {
    const facts = read({
      reviews: connection([
        review('Bot', 'github-actions', 'PENDING', head),
        { id: 'review-ghost', state: 'COMMENTED', body: '', author: null, commit: { oid: head } },
      ]),
    });

    expect(facts.botReviews).toEqual([]);
  });

  test('lists the humans whose latest review requests changes', () => {
    const facts = read({
      latestOpinionatedReviews: connection([
        { state: 'CHANGES_REQUESTED', author: { __typename: 'User', login: 'alice' } },
        { state: 'APPROVED', author: { __typename: 'User', login: 'bob' } },
        { state: 'DISMISSED', author: { __typename: 'User', login: 'carol' } },
        { state: 'CHANGES_REQUESTED', author: { __typename: 'Bot', login: 'github-actions' } },
        { state: 'CHANGES_REQUESTED', author: null },
      ]),
    });

    expect(facts.changesRequestedBy).toEqual(['alice', 'ghost']);
  });

  test('lists the comments, submitted reviews and thread replies of others, in that order', () => {
    const facts = read({
      comments: { nodes: [comment('comment-1', 'alice'), comment('comment-2', null)] },
      reviews: connection([
        review('User', 'alice', 'CHANGES_REQUESTED', head),
        review('Bot', 'github-actions', 'COMMENTED', earlierHead),
        review('User', 'bob', 'PENDING', head),
        { id: 'review-ghost', state: 'APPROVED', body: '', author: null, commit: null },
      ]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'alice', null),
          threadComment('reply-1', 'bob', 'thread-1'),
        ]),
        thread(true, [threadComment('reply-2', null, 'thread-2')]),
      ]),
    });

    expect(facts.activityByOthers).toEqual([
      { kind: 'comment', id: 'comment-1', login: 'alice' },
      { kind: 'comment', id: 'comment-2', login: 'ghost' },
      {
        kind: 'review',
        id: `review-alice-CHANGES_REQUESTED-${head}`,
        login: 'alice',
        state: 'CHANGES_REQUESTED',
      },
      {
        kind: 'review',
        id: `review-github-actions-COMMENTED-${earlierHead}`,
        login: 'github-actions',
        state: 'COMMENTED',
      },
      { kind: 'review', id: 'review-ghost', login: 'ghost', state: 'APPROVED' },
      { kind: 'reply', id: 'reply-1', login: 'bob' },
      { kind: 'reply', id: 'reply-2', login: 'ghost' },
    ]);
  });

  test('lists a reply once, without the review that GitHub makes to hold it', () => {
    const facts = read({
      reviews: connection([
        { ...review('User', 'alice', 'COMMENTED', head), id: 'review-of-reply' },
        { ...review('User', 'bob', 'COMMENTED', head), id: 'review-of-replies', body: ' \n' },
      ]),
      reviewThreads: connection([
        thread(false, [
          threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
          threadComment('reply-1', 'alice', 'thread-1', 'review-of-reply'),
          threadComment('reply-2', 'bob', 'thread-1', 'review-of-replies'),
        ]),
        thread(false, [threadComment('reply-3', 'bob', 'thread-2', 'review-of-replies')]),
      ]),
    });

    expect(facts.activityByOthers).toEqual([
      { kind: 'reply', id: 'reply-1', login: 'alice' },
      { kind: 'reply', id: 'reply-2', login: 'bob' },
      { kind: 'reply', id: 'reply-3', login: 'bob' },
    ]);
  });

  test.each([
    {
      name: 'also starts a thread',
      state: 'COMMENTED',
      comments: [
        threadComment('reply-1', 'alice', 'thread-1', 'review-1'),
        threadComment('thread-2', 'alice', null, 'review-1'),
      ],
    },
    {
      name: 'approves',
      state: 'APPROVED',
      comments: [threadComment('reply-1', 'alice', 'thread-1', 'review-1')],
    },
    {
      name: 'requests changes',
      state: 'CHANGES_REQUESTED',
      comments: [threadComment('reply-1', 'alice', 'thread-1', 'review-1')],
    },
    {
      name: 'has a summary',
      state: 'COMMENTED',
      body: 'See my replies.',
      comments: [threadComment('reply-1', 'alice', 'thread-1', 'review-1')],
    },
  ])('lists a review that holds a reply and $name beside the reply', (row) => {
    const { state, comments, body = '' } = row;

    const facts = read({
      reviews: connection([{ ...review('User', 'alice', state, head), id: 'review-1', body }]),
      reviewThreads: connection(comments.map((entry) => thread(false, [entry]))),
    });

    expect(facts.activityByOthers).toEqual([
      { kind: 'review', id: 'review-1', login: 'alice', state },
      { kind: 'reply', id: 'reply-1', login: 'alice' },
    ]);
  });

  test('leaves out what the author and the signed-in user wrote', () => {
    const output = makePullRequestResponse(
      {
        author: { login: 'author' },
        comments: {
          nodes: [
            comment('comment-1', 'author'),
            comment('comment-2', 'viewer'),
            comment('comment-3', 'alice'),
          ],
        },
        reviews: connection([
          review('User', 'author', 'COMMENTED', head),
          review('User', 'viewer', 'COMMENTED', head),
        ]),
        reviewThreads: connection([
          thread(false, [
            threadComment('reply-1', 'author', 'thread-1'),
            threadComment('reply-2', 'viewer', 'thread-1'),
          ]),
        ]),
      },
      'viewer',
    );

    const facts = parseFacts(output);

    expect(facts.activityByOthers).toEqual([{ kind: 'comment', id: 'comment-3', login: 'alice' }]);
  });

  test('counts the writing of a deleted account as that of another when the author exists', () => {
    const facts = read({
      comments: { nodes: [comment('comment-1', null)] },
      reviews: connection([]),
    });

    expect(facts.activityByOthers).toEqual([{ kind: 'comment', id: 'comment-1', login: 'ghost' }]);
  });

  test.each([
    {
      name: 'more review requests than one page holds',
      changes: { reviewRequests: connection([], true) },
      message:
        "gh returned more than 100 entries in 'reviewRequests', and fyr reads only the first 100",
    },
    {
      name: 'a requested reviewer that is not an object',
      changes: { reviewRequests: connection([{ requestedReviewer: 'copilot' }]) },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewRequests.nodes[0].requestedReviewer: Expected object | null',
    },
    {
      name: 'a requested bot without a login',
      changes: { reviewRequests: connection([{ requestedReviewer: { __typename: 'Bot' } }]) },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewRequests.nodes[0].requestedReviewer.login: Missing key',
    },
    {
      name: 'an author that is not an object',
      changes: { author: 'sQVe' },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.author: Expected object | null',
    },
    {
      name: 'comments that are not an object',
      changes: { comments: [] },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.comments: Expected object',
    },
    {
      name: 'comments that are not a list',
      changes: { comments: { nodes: null } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.comments.nodes: Expected array',
    },
    {
      name: 'a comment without an ID',
      changes: { comments: { nodes: [{ author: { login: 'alice' } }] } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.comments.nodes[0].id: Missing key',
    },
    {
      name: 'a comment whose author has no login',
      changes: { comments: { nodes: [{ id: 'comment-1', author: {} }] } },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.comments.nodes[0].author.login: Missing key',
    },
    {
      name: 'a review without an ID',
      changes: {
        reviews: connection([
          {
            state: 'COMMENTED',
            body: '',
            author: { __typename: 'User', login: 'alice' },
            commit: null,
          },
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviews.nodes[0].id: Missing key',
    },
    {
      name: 'a thread without comments',
      changes: { reviewThreads: connection([{ isResolved: true }]) },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].comments: Missing key',
    },
    {
      name: 'a thread comment whose earlier comment is not an object',
      changes: {
        reviewThreads: connection([
          thread(true, [{ id: 'reply-1', author: null, replyTo: 'thread-1' }]),
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].comments.nodes[0].replyTo: Expected object | null',
    },
    {
      name: 'a review whose summary is not a string',
      changes: {
        reviews: connection([{ ...review('User', 'alice', 'APPROVED', head), body: null }]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviews.nodes[0].body: Expected string',
    },
    {
      name: 'a thread comment whose review is not an object',
      changes: {
        reviewThreads: connection([
          thread(true, [
            { ...threadComment('reply-1', 'alice', 'thread-1'), pullRequestReview: 7 },
          ]),
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].comments.nodes[0].pullRequestReview: Expected object | null',
    },
    {
      name: 'a thread comment whose review has no ID',
      changes: {
        reviewThreads: connection([
          thread(true, [
            { ...threadComment('reply-1', 'alice', 'thread-1'), pullRequestReview: {} },
          ]),
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviewThreads.nodes[0].comments.nodes[0].pullRequestReview.id: Missing key',
    },
    {
      name: 'more reviews than one page holds',
      changes: { reviews: connection([], true) },
      message: "gh returned more than 100 entries in 'reviews', and fyr reads only the first 100",
    },
    {
      name: 'more reviewers with an opinion than one page holds',
      changes: { latestOpinionatedReviews: connection([], true) },
      message:
        "gh returned more than 100 entries in 'latestOpinionatedReviews', " +
        'and fyr reads only the first 100',
    },
    {
      name: 'a review whose commit is not an object',
      changes: {
        reviews: connection([
          review('Bot', 'github-actions', 'COMMENTED', head),
          { ...review('Bot', 'github-actions', 'COMMENTED', head), commit: 'abc' },
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviews.nodes[1].commit: Expected object | null',
    },
    {
      name: 'a review that is not submitted whose commit is not an object',
      changes: {
        reviews: connection([
          { ...review('Bot', 'github-actions', 'PENDING', head), commit: 'abc' },
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviews.nodes[0].commit: Expected object | null',
    },
    {
      name: 'a review that only holds a reply whose commit is not an object',
      changes: {
        reviews: connection([
          {
            ...review('Bot', 'github-actions', 'COMMENTED', head),
            id: 'review-of-reply',
            commit: 'abc',
          },
        ]),
        reviewThreads: connection([
          thread(false, [
            threadComment('thread-1', 'sQVe', null, 'review-of-thread'),
            threadComment('reply-1', 'github-actions', 'thread-1', 'review-of-reply'),
          ]),
        ]),
      },
      message:
        'gh returned an unexpected response at data.repository.pullRequest.reviews.nodes[0].commit: Expected object | null',
    },
  ])('refuses $name', ({ changes, message }) => {
    expect(() => read(changes)).toThrow(new GhResponseError({ message }));
  });
});
