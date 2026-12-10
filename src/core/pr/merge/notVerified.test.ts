import { describe, expect, test } from 'vitest';

import { listsUnverified } from './notVerified.ts';

describe('listsUnverified', () => {
  test.each([
    { case: 'text on the line', body: '**Lead.**\n\n**Not verified:** Windows.' },
    { case: 'a list below', body: '**Not verified:**\n- Windows.' },
    { case: 'a list below a blank line', body: '**Not verified:**\n\n* Windows.' },
    { case: 'a list below a line of spaces', body: '**Not verified:**\n   \n- Windows.' },
    { case: 'a numbered list below', body: '**Not verified:**\n1. Windows.' },
    { case: 'lines that end in CRLF', body: '**Not verified:**\r\n\r\n- Windows.\r\n' },
    {
      case: 'items under the second such line',
      body: '**Not verified:**\n\nFixes ME-1\n\n**Not verified:** Windows.',
    },
  ])('finds items in $case', ({ body }) => {
    expect(listsUnverified(body)).toBe(true);
  });

  test.each([
    { case: 'a body without the line', body: '**Lead.**\n\n- Windows.' },
    { case: 'a line with nothing after it', body: '**Not verified:**  \n' },
    { case: 'a line followed by another section', body: '**Not verified:**\n\nFixes ME-1\n- x' },
    { case: 'a line followed by a bold line', body: '**Not verified:**\n\n**Proof**:\n- x' },
    { case: 'the words inside a sentence', body: 'The **Not verified:** line lists gaps.' },
  ])('finds no item in $case', ({ body }) => {
    expect(listsUnverified(body)).toBe(false);
  });
});
