import { describe, expect, test } from 'vitest';

import { placeBlock, renderBlock } from './agentsBlock.ts';

describe('renderBlock', () => {
  test('joins the rules between the fyr markers with one blank line between rules', () => {
    const block = renderBlock(['# Coding\n\nBody.\n', '# Writing\n']);

    expect(block).toBe('<!-- fyr:start -->\n# Coding\n\nBody.\n\n# Writing\n<!-- fyr:end -->');
  });
});

describe('renderBlock with a rule that lacks a final newline', () => {
  test('ends the rule with a newline before the next rule and the end marker', () => {
    expect(renderBlock(['# A\nlast', '# B'])).toBe(
      '<!-- fyr:start -->\n# A\nlast\n\n# B\n<!-- fyr:end -->',
    );
  });
});

describe('placeBlock', () => {
  const block = '<!-- fyr:start -->\nnew\n<!-- fyr:end -->';

  test('makes a file that holds only the block when no file exists', () => {
    expect(placeBlock(undefined, block)).toEqual({ kind: 'placed', text: `${block}\n` });
  });

  test('puts the block at the top of a file without markers and keeps its text', () => {
    expect(placeBlock('# Mine\n\nKeep me.\n', block)).toEqual({
      kind: 'placed',
      text: `${block}\n\n# Mine\n\nKeep me.\n`,
    });
  });

  test('leaves its own output unchanged when placed again', () => {
    const placed = `# Mine\n\n${block}\nTail\n`;

    expect(placeBlock(placed, block)).toEqual({ kind: 'placed', text: placed });
  });

  test('replaces the old block in place and keeps the text around it byte for byte', () => {
    const before = 'Intro  \r\n\n';
    const after = '\n\nOutro\twith tabs\n';
    const file = `${before}<!-- fyr:start -->\nold\nlines\n<!-- fyr:end -->${after}`;

    expect(placeBlock(file, block)).toEqual({ kind: 'placed', text: `${before}${block}${after}` });
  });

  test.each([
    ['a start marker without an end marker', '<!-- fyr:start -->\nold\n'],
    ['an end marker without a start marker', 'old\n<!-- fyr:end -->\n'],
    ['an end marker before the start marker', '<!-- fyr:end -->\n<!-- fyr:start -->\n'],
    ['two end markers', '<!-- fyr:start -->\na\n<!-- fyr:end -->\nb\n<!-- fyr:end -->\n'],
    [
      'two blocks',
      '<!-- fyr:start -->\na\n<!-- fyr:end -->\n<!-- fyr:start -->\nb\n<!-- fyr:end -->\n',
    ],
  ])('refuses a file with %s', (_description, file) => {
    expect(placeBlock(file, block)).toEqual({ kind: 'brokenMarkers' });
  });
});
