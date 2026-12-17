import { describe, expect, test } from 'vitest';

import { verificationPatterns } from '../src/core/publish/publish.ts';
import { readInstructions } from './readInstructions.ts';

describe('PR verification file instructions', () => {
  test('writing rules list every verification and governance pattern and require omitting when untouched', () => {
    const writing = readInstructions('pr/templates/writing.md');

    for (const pattern of verificationPatterns) {
      expect(writing).toContain(`\`${pattern}\``);
    }

    expect(writing).toContain('`**Verification files:**`');
    expect(writing).toMatch(/leave .* out when untouched/iu);
  });

  test('pr skill checks dry-run verification file lines and includes touched files in the final report', () => {
    const prSkill = readInstructions('pr/SKILL.md');

    expect(prSkill).toContain('`Verification file:`');
    expect(prSkill).toContain('`**Verification files:**`');

    expect(prSkill).toMatch(
      /On `Verification files: unknown`, fetch the base from the remote of `repository` and run it again/u,
    );

    expect(prSkill).toMatch(/never `gh stack view`, then go back to step 1 once for the new base/u);
    expect(prSkill).toMatch(/when the report's verification lines differ from the preview's/u);
    expect(prSkill).toMatch(/attach each image or video the body lacks/u);
    expect(prSkill).toMatch(/what stays unknown under "Not verified"/u);
    expect(prSkill).toMatch(/Report .*verification files.*omit when none/iu);
  });

  test('pr-feedback skill lists the verification files that its push changes', () => {
    const feedbackSkill = readInstructions('pr-feedback/SKILL.md');

    expect(feedbackSkill).toMatch(
      /With `push`, match the body's verification files to its lines by `pr` step 7, else keep them\. Preview again if `body` changed/u,
    );
  });
});
