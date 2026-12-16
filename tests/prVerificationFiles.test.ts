import { describe, expect, test } from 'vitest';

import { readInstructions } from './readInstructions.ts';

const requiredPatterns = [
  '.github/workflows/',
  'stomme.toml',
  'knip.json',
  'stryker*',
  'vitest*',
  'vite.config.*',
  'sgconfig.yml',
  'ast-grep/',
  '.dependency-cruiser*',
  'CODEOWNERS',
  'tests/laws/',
];

describe('PR verification file instructions', () => {
  test('writing rules list every verification and governance pattern and require omitting when untouched', () => {
    const writing = readInstructions('pr/templates/writing.md');

    for (const pattern of requiredPatterns) {
      expect(writing).toContain(`\`${pattern}\``);
    }

    expect(writing).toContain('`**Verification files:**`');
    expect(writing).toMatch(/leave .* out when untouched/iu);
  });

  test('pr skill checks dry-run verification file lines and includes touched files in the final report', () => {
    const prSkill = readInstructions('pr/SKILL.md');

    expect(prSkill).toContain('`Verification file:`');
    expect(prSkill).toContain('`**Verification files:**`');
    expect(prSkill).toMatch(/Report .*verification files.*omit when none/iu);
  });
});
