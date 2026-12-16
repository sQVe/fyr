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
      body: '**Not verified:**\n\n## Proof\n\n**Not verified:** Windows.',
    },
    {
      case: 'a list marker with its text on the next line',
      body: '**Not verified:**\n\n-\n  Windows',
    },
    { case: 'a plain line below', body: '**Not verified:**\nWindows and macOS' },
    { case: 'a plain line below a blank line', body: '**Not verified:**\n\nFixes ME-1\n- x' },
    { case: 'a line below that starts with a number sign', body: '**Not verified:**\n#12 fails.' },
    {
      case: 'a line below that starts in bold',
      body: '**Not verified:**\n**Windows** is untested.',
    },
    { case: 'a bold label with text after it', body: '**Not verified:**\n**Windows:** untested.' },
    { case: 'stars before a space', body: '**Not verified:**\n** Windows was never tested **' },
    { case: 'stars with a space before the closing', body: '**Not verified:**\n**Windows **' },
    { case: 'a number sign indented as code', body: '**Not verified:**\n\n    ## Windows' },
    { case: 'a marker in another letter case', body: '**NOT Verified:** Windows.' },
    { case: 'a marker with its colon outside', body: '**Not verified**: Windows.' },
    { case: 'a marker after three spaces', body: '   **Not verified:** Windows.' },
    { case: 'a marker in a dash item', body: '- **Not verified:** Windows.' },
    { case: 'a marker in a star item', body: '* **Not verified**:\nWindows' },
    { case: 'a marker in a plus item', body: '+ **Not verified:** Windows.' },
    { case: 'a marker in a numbered item', body: '1. **Not verified:** Windows.' },
    { case: 'a marker in an item numbered with a bracket', body: '12) **Not verified:** x' },
    { case: 'a marker in a nested item', body: '- Checks:\n    - **Not verified:** Windows.' },
    { case: 'a marker in a task item', body: '- [ ] **Not verified:** Windows.' },
    { case: 'a marker in a quote', body: '> **Not verified:** Windows.' },
    { case: 'an indented template heading', body: '   ###### NOT Verified  \n- Search fails.' },
    { case: 'a heading with an inline gap', body: '# Not verified: Search fails.' },
    { case: 'a heading with a tab', body: '##\tNot verified\n- Search fails.' },
    { case: 'a marker in a heading', body: '## **Not verified:**\n- Windows.' },
    { case: 'a no-break space inside the marker', body: '**Not\u00a0verified:** Windows.' },
    { case: 'a tab inside the marker', body: '**Not\tverified:** Windows.' },
    { case: 'a no-break space after number signs', body: '**Not verified:**\n\n##\u00a0Windows' },
  ])('finds items in $case', ({ body }) => {
    expect(listsUnverified(body)).toBe(true);
  });

  test.each([
    { case: 'an empty template section', body: '## Not verified\n\n## Proof\n- Passed' },
    { case: 'a different heading', body: '## Not verified by this tool\n- Example' },
    { case: 'a heading in a code block', body: '    ## Not verified\n- Example' },
    { case: 'a missing heading separator', body: '##Not verified\n- Example' },
    { case: 'too many heading signs', body: '####### Not verified\n- Example' },
    { case: 'a body without the line', body: '**Lead.**\n\n- Windows.' },
    {
      case: 'a line of follow-up tickets',
      body: 'Fixes ME-1\n\n**Follow-ups:** ME-2, a slow search.',
    },
    { case: 'a line with nothing after it', body: '**Not verified:**  \n' },
    { case: 'a line followed only by blank lines', body: '**Not verified:**\n\n   \n\n' },
    { case: 'a line followed by a heading', body: '**Not verified:**\n\n## Proof\n- x' },
    { case: 'a line followed by an indented heading', body: '**Not verified:**\n\n   ## Proof' },
    { case: 'a line followed by a bold label', body: '**Not verified:**\n\n**Next:**\n- x' },
    { case: 'a line followed by a bold line', body: '**Not verified:**\n\n**Proof**:\n- x' },
    { case: 'the words inside a sentence', body: 'The **Not verified:** line lists gaps.' },
    { case: 'an empty marker with its colon outside', body: '**Not verified**:\n\n## Proof' },
    {
      case: 'a line followed by follow-up tickets',
      body: '**Not verified:**\n\n**Follow-ups:** ME-2, a slow search.',
    },
    {
      case: 'a line followed by follow-up tickets with the colon outside',
      body: '**Not verified:**\n\n**Follow-ups**: ME-2, a slow search.',
    },
    { case: 'a marker indented as code', body: '    **Not verified:** Windows.' },
  ])('finds no item in $case', ({ body }) => {
    expect(listsUnverified(body)).toBe(false);
  });
});
