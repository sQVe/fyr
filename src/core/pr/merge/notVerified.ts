const marker = '**Not verified:**';

const listItemPattern = /^\s*(?:[-*+]|\d+[.)])\s+\S/u;

const hasItems = (line: string, below: readonly string[]): boolean => {
  if (line.slice(marker.length).trim() !== '') {
    return true;
  }

  const next = below.find((candidate) => candidate.trim() !== '');

  return listItemPattern.test(next ?? '');
};

// Whether a pull request body lists something under a line that starts with `**Not verified:**`,
// after the colon or as a list below.
export const listsUnverified = (body: string): boolean => {
  const lines = body.split(/\r?\n/u);

  return lines.some(
    (line, index) => line.startsWith(marker) && hasItems(line, lines.slice(index + 1)),
  );
};
