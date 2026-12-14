import { expect, test } from 'vitest';

import { readInstructions } from './readInstructions.ts';

test('requires an agreed result and proof before a partial PR can pass', () => {
  const audit = readInstructions('audit/SKILL.md');
  const publication = readInstructions('pr/SKILL.md');

  expect(audit).toContain('Only the owner or the agreed source can narrow scope');
  expect(audit).toContain('an observable result and a check');
  expect(publication).toContain('A partial PR needs proof of its own result');
  expect(publication).toContain('A closing PR needs the whole outcome');
});

test('blocks unattended merges on an in-scope gap even on a ready PR', () => {
  const delivery = readInstructions('full-send/SKILL.md');

  expect(delivery).toMatch(/Before every merge attempt.*stop.*any in-scope gap.*fyr pr merge/su);
});
