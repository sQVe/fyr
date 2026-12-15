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

  expect(replies).toMatch(
    /Skill invocation, agreement with an assessment, code approval and\s+grants do not count/u,
  );

  expect(replies).toContain('get new acceptance for a revised plan that contains drafts');
});

test('feedback still judges new points and carries unpushed fixes after a draft is held', () => {
  const feedback = readInstructions('pr-feedback/SKILL.md');

  expect(feedback).toContain('unchanged feedback with held or declined drafts');
  expect(feedback).toContain('Unpushed fixes from this run count as work');
});

test('feedback uses the active budget for its CI deadline', () => {
  const feedback = readInstructions('pr-feedback/SKILL.md');

  expect(feedback).toContain('Exclude time awaiting draft approval');

  expect(feedback).toContain(
    "`fyr pr wait <pr> --until green --deadline <instant>` with the run's deadline",
  );
});

test('feedback keeps held drafts and paired resolutions out of later rounds', () => {
  const feedback = readInstructions('pr-feedback/SKILL.md');

  expect(feedback).toMatch(
    /Keep held or declined drafts and their paired resolutions out of this plan and later rounds/u,
  );
});
