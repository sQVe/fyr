import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { readInstructions } from './readInstructions.ts';

test('feedback shows drafts from the same plan bytes that approval will publish', () => {
  const feedback = readInstructions('pr-feedback/SKILL.md');

  expect(feedback).toMatch(/show the PR URL, each draft's destination and any paired resolution/u);
  expect(feedback).toMatch(/same bytes.*?hash to the preview digest/u);

  expect(feedback).toMatch(
    /explicit acceptance, then run `fyr pr feedback publish <plan> --approved-sha256/u,
  );
});

test('the owner explicitly accepts both the drafts and paired resolutions in the same thread', () => {
  const replyRules = new URL('../rules/replies.md', import.meta.url);
  const replies = readFileSync(replyRules, 'utf8');

  expect(replies).toMatch(/exact text, destination and\s+any paired thread resolution/u);

  expect(replies).toMatch(
    /explicitly accepts the drafts and paired\s+resolutions in the same thread/u,
  );
});

test('feedback keeps held drafts and paired resolutions out of later rounds', () => {
  const feedback = readInstructions('pr-feedback/SKILL.md');

  expect(feedback).toMatch(
    /Keep held or declined drafts and their paired resolutions out of this plan and later rounds/u,
  );
});
