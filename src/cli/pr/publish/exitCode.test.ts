import { describe, expect, test } from 'vitest';

import { findExitCode } from './exitCode.ts';
import type { PublishTag } from './exitCode.ts';

describe('findExitCode', () => {
  test('says who acts next for each tag', () => {
    const tags: PublishTag[] = [
      'previewed',
      'done',
      'drift',
      'refused',
      'needs-approval',
      'failed-call',
      'unknown',
      'could-not-run',
    ];

    expect(tags.map(findExitCode)).toEqual([0, 0, 1, 1, 1, 1, 5, 2]);
  });
});
