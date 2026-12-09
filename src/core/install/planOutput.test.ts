import { describe, expect, test } from 'vitest';

import { describePlan } from './planOutput.ts';

describe('describePlan', () => {
  test('names each action and conflict with paths under the home folder shortened', () => {
    const home = '/home/me';

    const text = describePlan(
      {
        actions: [
          { kind: 'link', path: '/home/me/.claude/skills/tdd', target: '/src/skills/tdd' },
          {
            kind: 'relink',
            path: '/home/me/.claude/skills/pr',
            target: '/src/skills/pr',
            previousTarget: '/src/skills/old-pr',
          },
          {
            kind: 'remove',
            path: '/home/me/.claude/skills/old',
            previousTarget: '/src/skills/old',
          },
          {
            kind: 'writeBlock',
            path: '/home/me/.codex/AGENTS.md',
            destination: '/home/me/.codex/AGENTS.md',
            text: '',
            previousText: undefined,
            previousLineCount: undefined,
            lineCount: 9,
          },
          {
            kind: 'writeBlock',
            path: '/home/me/.pi/agent/AGENTS.md',
            destination: '/home/me/.pi/agent/AGENTS.md',
            text: '',
            previousText: '',
            previousLineCount: 7,
            lineCount: 9,
          },
        ],
        conflicts: [
          { path: '/home/me/.claude/rules/x.md', reason: 'a file that fyr does not own' },
        ],
        skipped: [{ harness: 'Pi', folder: '/home/me/.pi/agent' }],
      },
      home,
    );

    expect(text).toBe(
      [
        'Skip Pi: ~/.pi/agent does not exist',
        'link ~/.claude/skills/tdd to /src/skills/tdd',
        'relink ~/.claude/skills/pr to /src/skills/pr',
        'remove ~/.claude/skills/old',
        'add block to ~/.codex/AGENTS.md (9 lines)',
        'update block in ~/.pi/agent/AGENTS.md (from 7 to 9 lines)',
        'conflict ~/.claude/rules/x.md: a file that fyr does not own',
        '',
      ].join('\n'),
    );
  });
});
