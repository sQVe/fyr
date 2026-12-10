// The marker may be indented by up to three spaces or start a list item, with its colon inside or
// after the bold.
const markerPattern = /^ {0,3}(?:(?:[-*+]|\d+[.)])[ \t]+)?\*\*not verified(?::\*\*|\*\*:)/iu;

// A heading, or a line that holds only a bold label, opens the next section of the body. A line
// with text after its bold start is an item, such as `**Windows** is untested.`
const sectionStartPattern = /^(?: {0,3}#{1,6}(?:\s|$)|\*\*(?!\s)[^*]+(?<!\s)\*\*:?\s*$)/u;

// `rest` is what the marker line holds after the marker.
const hasItems = (rest: string, below: readonly string[]): boolean => {
  if (rest.trim() !== '') {
    return true;
  }

  const next = below.find((candidate) => candidate.trim() !== '');

  return next !== undefined && !sectionStartPattern.test(next);
};

// Whether a pull request body lists something under a `**Not verified:**` line, after the marker or
// in the section that the line opens.
export const listsUnverified = (body: string): boolean => {
  const lines = body.split(/\r?\n/u);

  return lines.some((line, index) => {
    const marker = markerPattern.exec(line)?.[0];

    if (marker === undefined) {
      return false;
    }

    return hasItems(line.slice(marker.length), lines.slice(index + 1));
  });
};
