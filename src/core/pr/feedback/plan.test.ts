import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { inputError } from '../../publish/json.ts';
import { parsePlan } from './plan.ts';

type JsonRecord = Record<string, unknown>;

const documentDigest = 'a'.repeat(64);
const pushedHead = '1'.repeat(40);

const fullPlan: JsonRecord = {
  version: 2,
  document: { path: '/tmp/feedback.json', sha256: documentDigest },
  push: pushedHead,
  body: 'Adds the read and the publish.',
  reruns: [],
  replies: [{ threadId: 'thread-1', body: 'Fixed in `1111111`.' }],
  summaryComment: 'Both points are fixed.',
  resolves: ['thread-1'],
};

const smallestPlan: JsonRecord = {
  version: 2,
  document: { path: '/tmp/feedback.json', sha256: documentDigest },
  reruns: [],
  replies: [],
  resolves: [],
};

const without = (plan: JsonRecord, key: string): JsonRecord => {
  const kept = Object.entries(plan).filter(([name]) => name !== key);

  return Object.fromEntries(kept);
};

describe('parsePlan', () => {
  test('reads every key of a plan', () => {
    expect(parsePlan(fullPlan)).toEqual(without(fullPlan, 'version'));
  });

  test('reads the frozen plan of version 2', () => {
    const frozen: unknown = JSON.parse(
      readFileSync(new URL('fixtures/plan-2.json', import.meta.url), 'utf8'),
    );

    expect(parsePlan(frozen)).toEqual(without(fullPlan, 'version'));
  });

  test('reads the reruns of a plan that pushes nothing', () => {
    const reruns = [{ runId: 47, jobId: 146 }];

    expect(parsePlan({ ...smallestPlan, reruns }).reruns).toEqual(reruns);
  });

  test('reads a plan without its optional keys', () => {
    expect(parsePlan(smallestPlan)).toEqual({
      ...without(smallestPlan, 'version'),
      push: undefined,
      body: undefined,
      summaryComment: undefined,
    });
  });

  test('reads an empty body, which clears the body of the pull request', () => {
    expect(parsePlan({ ...smallestPlan, body: '' }).body).toBe('');
  });

  test.each([
    ['a list', [], 'plan is not an object'],
    ['null', null, 'plan is not an object'],
    ['a key it does not know', { ...fullPlan, summary: 'x' }, 'plan has the unknown key summary'],
    [
      'no version',
      without(fullPlan, 'version'),
      'plan has no version; write the plan again with version 2, ' +
        'and run fyr pr feedback publish <plan> --dry-run again',
    ],
    [
      'a later version',
      { ...fullPlan, version: 3, summary: 'x' },
      'plan has the version 3, and this fyr reads only version 2; ' +
        'write the plan again with version 2, and run fyr pr feedback publish <plan> --dry-run again',
    ],
    [
      'the plan of version 1, which named a mode',
      JSON.parse(readFileSync(new URL('fixtures/plan-1.json', import.meta.url), 'utf8')) as unknown,
      'plan has the version 1, and this fyr reads only version 2; ' +
        'write the plan again with version 2, and run fyr pr feedback publish <plan> --dry-run again',
    ],
    [
      'a version that is text',
      { ...fullPlan, version: '2' },
      'plan has a version that is not a number, and this fyr reads only version 2; ' +
        'write the plan again with version 2, and run fyr pr feedback publish <plan> --dry-run again',
    ],
    [
      'a version that is a list nested too deep to print',
      { ...fullPlan, version: JSON.parse(`${'['.repeat(20_000)}${']'.repeat(20_000)}`) as unknown },
      'plan has a version that is not a number, and this fyr reads only version 2; ' +
        'write the plan again with version 2, and run fyr pr feedback publish <plan> --dry-run again',
    ],
    [
      'a push and a rerun',
      { ...fullPlan, reruns: [{ runId: 47, jobId: 146 }] },
      'plan.reruns cannot go with plan.push, because the push replaces the head that the jobs ran for',
    ],
    ['no document', without(fullPlan, 'document'), 'plan.document is missing'],
    [
      'a document that is a path',
      { ...fullPlan, document: '/x' },
      'plan.document is not an object',
    ],
    [
      'a document with a key it does not know',
      { ...fullPlan, document: { path: '/x', sha256: documentDigest, sha: 'x' } },
      'plan.document has the unknown key sha',
    ],
    [
      'a document without a path',
      { ...fullPlan, document: { sha256: documentDigest } },
      'plan.document.path is missing',
    ],
    [
      'a document without a digest',
      { ...fullPlan, document: { path: '/x' } },
      'plan.document.sha256 is missing',
    ],
    [
      'a document path that is no text',
      { ...fullPlan, document: { path: 7, sha256: documentDigest } },
      'plan.document.path is not a string',
    ],
    [
      'a relative document path',
      { ...fullPlan, document: { path: 'feedback.json', sha256: documentDigest } },
      'plan.document.path is not an absolute path',
    ],
    [
      'a document digest in upper case',
      { ...fullPlan, document: { path: '/x', sha256: 'A'.repeat(64) } },
      'plan.document.sha256 is not a SHA-256 digest of 64 lowercase hex digits',
    ],
    ['a mode', { ...fullPlan, mode: 'approved' }, 'plan has the unknown key mode'],
    [
      'a short commit to push',
      { ...fullPlan, push: '1111111' },
      'plan.push is not a full commit SHA of 40 lowercase hex digits',
    ],
    [
      'a commit to push that is too long',
      { ...fullPlan, push: '1'.repeat(41) },
      'plan.push is not a full commit SHA of 40 lowercase hex digits',
    ],
    [
      'a branch to push',
      { ...fullPlan, push: 'refs/heads/main' },
      'plan.push is not a full commit SHA of 40 lowercase hex digits',
    ],
    ['a null commit to push', { ...fullPlan, push: null }, 'plan.push is not a string'],
    ['a body that is no text', { ...fullPlan, body: ['x'] }, 'plan.body is not a string'],
    ['no reruns', without(fullPlan, 'reruns'), 'plan.reruns is missing'],
    ['reruns that are no list', { ...fullPlan, reruns: {} }, 'plan.reruns is not a list'],
    ['a rerun that is a number', { ...fullPlan, reruns: [47] }, 'plan.reruns[0] is not an object'],
    [
      'a rerun with a key it does not know',
      { ...fullPlan, reruns: [{ runId: 47, jobId: 146, attempt: 1 }] },
      'plan.reruns[0] has the unknown key attempt',
    ],
    [
      'a rerun whose run is text',
      { ...fullPlan, reruns: [{ runId: '47', jobId: 146 }] },
      'plan.reruns[0].runId is not a number',
    ],
    [
      'a rerun whose run is not a safe integer',
      { ...fullPlan, reruns: [{ runId: 1.5, jobId: 146 }] },
      'plan.reruns[0].runId is not a safe integer',
    ],
    [
      'a rerun whose job exceeds safe integer range',
      { ...fullPlan, reruns: [{ runId: 47, jobId: Number.MAX_SAFE_INTEGER + 1 }] },
      'plan.reruns[0].jobId is not a safe integer',
    ],
    [
      'a rerun without a job',
      { ...fullPlan, reruns: [{ runId: 47 }] },
      'plan.reruns[0].jobId is missing',
    ],
    [
      'two reruns of one run',
      {
        ...fullPlan,
        reruns: [
          { runId: 47, jobId: 146 },
          { runId: 48, jobId: 147 },
          { runId: 47, jobId: 148 },
        ],
      },
      'plan.reruns[2] reruns the run 47, which plan.reruns[0] already reruns',
    ],
    ['no replies', without(fullPlan, 'replies'), 'plan.replies is missing'],
    ['replies that are no list', { ...fullPlan, replies: 'x' }, 'plan.replies is not a list'],
    [
      'a reply with a key it does not know',
      { ...fullPlan, replies: [{ threadId: 'thread-1', body: 'x', resolve: true }] },
      'plan.replies[0] has the unknown key resolve',
    ],
    [
      'a reply without a thread',
      { ...fullPlan, replies: [{ body: 'x' }] },
      'plan.replies[0].threadId is missing',
    ],
    [
      'a reply whose body is blank',
      { ...fullPlan, replies: [{ threadId: 'thread-1', body: ' \n' }] },
      'plan.replies[0].body is blank',
    ],
    [
      'two replies in one thread',
      {
        ...fullPlan,
        replies: [
          { threadId: 'thread-1', body: 'x' },
          { threadId: 'thread-1', body: 'y' },
        ],
      },
      'plan.replies[1] answers the thread thread-1, which plan.replies[0] already answers',
    ],
    [
      'a summary comment that is no text',
      { ...fullPlan, summaryComment: 1 },
      'plan.summaryComment is not a string',
    ],
    [
      'a blank summary comment',
      { ...fullPlan, summaryComment: '' },
      'plan.summaryComment is blank',
    ],
    [
      'a body with a NUL character',
      { ...fullPlan, body: 'a\0b' },
      'plan.body holds a NUL character, which no gh argument can carry',
    ],
    [
      'a reply with a NUL character',
      { ...fullPlan, replies: [{ threadId: 'thread-1', body: 'a\0b' }] },
      'plan.replies[0].body holds a NUL character, which no gh argument can carry',
    ],
    [
      'a summary comment with a NUL character',
      { ...fullPlan, summaryComment: 'a\0b' },
      'plan.summaryComment holds a NUL character, which no gh argument can carry',
    ],
    [
      'a body with a lone surrogate',
      { ...fullPlan, body: 'a\uD800b' },
      'plan.body holds a lone UTF-16 surrogate, which gh would send as U+FFFD',
    ],
    [
      'a reply with a lone surrogate',
      { ...fullPlan, replies: [{ threadId: 'thread-1', body: 'a\uDC00' }] },
      'plan.replies[0].body holds a lone UTF-16 surrogate, which gh would send as U+FFFD',
    ],
    [
      'a summary comment with a lone surrogate',
      { ...fullPlan, summaryComment: '\uD83Da' },
      'plan.summaryComment holds a lone UTF-16 surrogate, which gh would send as U+FFFD',
    ],
    ['no resolves', without(fullPlan, 'resolves'), 'plan.resolves is missing'],
    ['resolves that are no list', { ...fullPlan, resolves: null }, 'plan.resolves is not a list'],
    [
      'a resolve that is no text',
      { ...fullPlan, resolves: ['thread-1', 2] },
      'plan.resolves[1] is not a string',
    ],
    [
      'one thread resolved twice',
      { ...fullPlan, resolves: ['thread-2', 'thread-1', 'thread-1'] },
      'plan.resolves[2] names the thread thread-1, which plan.resolves[1] already names',
    ],
  ])('refuses a plan that is or has %s', (_name, plan, message) => {
    expect(() => parsePlan(plan)).toThrow(inputError(message));
  });
});
