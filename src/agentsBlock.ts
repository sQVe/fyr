export type BlockPlacement = { kind: 'placed'; text: string } | { kind: 'brokenMarkers' };

const startMarker = '<!-- fyr:start -->';
const endMarker = '<!-- fyr:end -->';

const countOccurrences = (text: string, marker: string): number => text.split(marker).length - 1;

const endWithNewline = (text: string): string => (text.endsWith('\n') ? text : `${text}\n`);

export const renderBlock = (rules: string[]): string => {
  return `${startMarker}\n${rules.map(endWithNewline).join('\n')}${endMarker}`;
};

export const placeBlock = (fileText: string | undefined, block: string): BlockPlacement => {
  if (fileText === undefined) {
    return { kind: 'placed', text: `${block}\n` };
  }

  const startCount = countOccurrences(fileText, startMarker);
  const endCount = countOccurrences(fileText, endMarker);

  if (startCount === 0 && endCount === 0) {
    return { kind: 'placed', text: `${block}\n\n${fileText}` };
  }

  const start = fileText.indexOf(startMarker);
  const end = fileText.indexOf(endMarker);
  const hasOneBlock = startCount === 1 && endCount === 1;

  if (!hasOneBlock || end < start) {
    return { kind: 'brokenMarkers' };
  }

  const text = `${fileText.slice(0, start)}${block}${fileText.slice(end + endMarker.length)}`;

  return { kind: 'placed', text };
};
