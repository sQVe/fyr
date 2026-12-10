type BlockPlacement =
  | { kind: 'placed'; text: string; previousBlock: string | undefined }
  | { kind: 'missingMarker' | 'repeatedMarker' | 'reversedMarkers' };

const startMarker = '<!-- fyr:start -->';
const endMarker = '<!-- fyr:end -->';

export const holdsMarker = (text: string): boolean => {
  return text.includes(startMarker) || text.includes(endMarker);
};

const endWithNewline = (text: string): string => (text.endsWith('\n') ? text : `${text}\n`);

// Antigravity loads a file from its rules folder only with this frontmatter. Only this exact
// header is stripped, so a rule that opens with a horizontal rule keeps its text.
export const alwaysOnFrontmatter = /^---\r?\ntrigger: always_on\r?\n---(?:\r?\n)+/;

const dropFrontmatter = (rule: string): string => rule.replace(alwaysOnFrontmatter, '');

export const renderBlock = (rules: string[]): string => {
  const bodies = rules.map(dropFrontmatter).map(endWithNewline);

  return `${startMarker}\n${bodies.join('\n')}${endMarker}`;
};

export const placeBlock = (fileText: string | undefined, block: string): BlockPlacement => {
  if (fileText === undefined) {
    return { kind: 'placed', text: `${block}\n`, previousBlock: undefined };
  }

  const start = fileText.indexOf(startMarker);
  const end = fileText.indexOf(endMarker);

  if (start === -1 && end === -1) {
    return { kind: 'placed', text: `${block}\n\n${fileText}`, previousBlock: undefined };
  }

  if (start === -1 || end === -1) {
    return { kind: 'missingMarker' };
  }

  if (fileText.lastIndexOf(startMarker) !== start || fileText.lastIndexOf(endMarker) !== end) {
    return { kind: 'repeatedMarker' };
  }

  if (end < start) {
    return { kind: 'reversedMarkers' };
  }

  const afterEnd = end + endMarker.length;
  const previousBlock = fileText.slice(start, afterEnd);
  const text = `${fileText.slice(0, start)}${block}${fileText.slice(afterEnd)}`;

  return { kind: 'placed', text, previousBlock };
};
