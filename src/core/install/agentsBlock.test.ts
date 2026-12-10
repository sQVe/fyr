import { prop } from '@effect/vitest';
import { Schema } from 'effect';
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

describe('renderBlock with a rule that has frontmatter', () => {
  test('leaves out the leading frontmatter and keeps a later horizontal rule', () => {
    const rule = '---\ntrigger: always_on\n---\n\n# Coding\n\n---\n\nTail.\n';

    expect(renderBlock([rule, rule.replace('Coding', 'Writing')])).toBe(
      '<!-- fyr:start -->\n# Coding\n\n---\n\nTail.\n\n# Writing\n\n---\n\nTail.\n<!-- fyr:end -->',
    );
  });
});

describe('renderBlock with a rule that starts with other metadata-like lines', () => {
  test('keeps a horizontal rule and heading that only look like frontmatter', () => {
    const rule = '---\nMode: strict\n---\n\nTail.\n';

    expect(renderBlock([rule])).toBe(`<!-- fyr:start -->\n${rule}<!-- fyr:end -->`);
  });

  test('keeps an always-on header that a rule shows as a later example', () => {
    const rule = '# Rules\n\n---\ntrigger: always_on\n---\n\nTail.\n';

    expect(renderBlock([rule])).toBe(`<!-- fyr:start -->\n${rule}<!-- fyr:end -->`);
  });
});

describe('renderBlock with a rule saved with CRLF line endings', () => {
  test('leaves out frontmatter that ends its lines with CRLF', () => {
    const rule = '---\r\ntrigger: always_on\r\n---\r\n\r\n# Coding\r\n';

    expect(renderBlock([rule])).toBe('<!-- fyr:start -->\n# Coding\r\n<!-- fyr:end -->');
  });
});

describe('renderBlock with a rule that starts with a horizontal rule', () => {
  test('keeps the text between two horizontal rules', () => {
    const rule = '---\n\n# Section\n\nKeep this.\n\n---\n\nTail.\n';

    expect(renderBlock([rule])).toBe(`<!-- fyr:start -->\n${rule}<!-- fyr:end -->`);
  });
});

describe('placeBlock', () => {
  const block = '<!-- fyr:start -->\nnew\n<!-- fyr:end -->';

  test('makes a file that holds only the block when no file exists', () => {
    expect(placeBlock(undefined, block)).toEqual({
      kind: 'placed',
      text: `${block}\n`,
      previousBlock: undefined,
    });
  });

  test('puts the block at the top of a file without markers and keeps its text', () => {
    expect(placeBlock('# Mine\n\nKeep me.\n', block)).toEqual({
      kind: 'placed',
      text: `${block}\n\n# Mine\n\nKeep me.\n`,
      previousBlock: undefined,
    });
  });

  prop(
    'leaves its own output unchanged when placed again',
    [Schema.String, Schema.String],
    ([prefix, suffix]) => {
      const before = prefix.replaceAll('<', '');
      const after = suffix.replaceAll('<', '');
      const placed = `${before}${block}${after}`;

      const placement = placeBlock(placed, block);

      return (
        placement.kind === 'placed' &&
        placement.text === placed &&
        placement.previousBlock === block
      );
    },
  );

  test('replaces the old block in place and keeps the text around it byte for byte', () => {
    const before = 'Intro  \r\n\n';
    const after = '\n\nOutro\twith tabs\n';
    const previousBlock = '<!-- fyr:start -->\nold\nlines\n<!-- fyr:end -->';
    const file = `${before}${previousBlock}${after}`;

    expect(placeBlock(file, block)).toEqual({
      kind: 'placed',
      text: `${before}${block}${after}`,
      previousBlock,
    });
  });

  test.each([
    ['a start marker without an end marker', '<!-- fyr:start -->\nold\n', 'missingMarker'],
    ['an end marker without a start marker', 'old\n<!-- fyr:end -->\n', 'missingMarker'],
    [
      'an end marker before the start marker',
      '<!-- fyr:end -->\n<!-- fyr:start -->\n',
      'reversedMarkers',
    ],
    [
      'two end markers',
      '<!-- fyr:start -->\na\n<!-- fyr:end -->\nb\n<!-- fyr:end -->\n',
      'repeatedMarker',
    ],
    [
      'two blocks',
      '<!-- fyr:start -->\na\n<!-- fyr:end -->\n<!-- fyr:start -->\nb\n<!-- fyr:end -->\n',
      'repeatedMarker',
    ],
  ])('refuses a file with %s', (_description, file, kind) => {
    expect(placeBlock(file, block)).toEqual({ kind });
  });
});
