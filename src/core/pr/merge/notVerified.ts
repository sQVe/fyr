// The marker may be indented by up to three spaces, follow heading signs, or start a list item, a
// task item or a quote at any depth, with its colon inside or after the bold. Any space counts
// inside it, so a no-break space or a tab cannot hide it.
const markerPattern =
  /^(?:[ \t]*(?:(?:>|[-*+]|\d+[.)]|\[[ xX]\])[ \t]*)+| {0,3}(?:#{1,6}[ \t]+)?)\*\*\s*not\s+verified\s*(?::\s*\*\*|\*\*\s*:)/iu;

// A heading, or a line that holds only a bold label, opens the next section of the body. A line
// with text after its bold start is an item, such as `**Windows** is untested.` Only a space or a
// tab after the number signs makes a heading.
const sectionStartPattern = /^(?: {0,3}#{1,6}(?:[ \t]|$)|\*\*(?!\s)[^*]+(?<!\s)\*\*:?\s*$)/u;

const isBlank = (line: string): boolean => line.trim() === '';

// The first line at or after `start` that is not blank. A loop, so that a body of many markers
// costs no copy of the lines below each one.
const findNextLine = (lines: readonly string[], start: number): string | undefined => {
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? '';

    if (!isBlank(line)) {
      return line;
    }
  }

  return undefined;
};

// `rest` is what the marker line holds after the marker, and the lines below it start at `below`.
const hasItems = (rest: string, lines: readonly string[], below: number): boolean => {
  if (!isBlank(rest)) {
    return true;
  }

  const next = findNextLine(lines, below);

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

    return hasItems(line.slice(marker.length), lines, index + 1);
  });
};
