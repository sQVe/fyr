const marker = '**Not verified:**';

// A heading, or a line that holds only a bold label, opens the next section of the body. A line
// with text after its bold start is an item, such as `**Windows** is untested.`
const sectionStartPattern = /^(?: {0,3}#{1,6}(?:\s|$)|\*\*(?!\s)[^*]+(?<!\s)\*\*:?\s*$)/u;

const hasItems = (line: string, below: readonly string[]): boolean => {
  if (line.slice(marker.length).trim() !== '') {
    return true;
  }

  const next = below.find((candidate) => candidate.trim() !== '');

  return next !== undefined && !sectionStartPattern.test(next);
};

// Whether a pull request body lists something under a line that starts with `**Not verified:**`,
// after the colon or in the section that the line opens.
export const listsUnverified = (body: string): boolean => {
  const lines = body.split(/\r?\n/u);

  return lines.some(
    (line, index) => line.startsWith(marker) && hasItems(line, lines.slice(index + 1)),
  );
};
